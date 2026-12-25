// story: P4-01 · 07 §0, §4 · 10 §3 (the trade legs of P-03) · rules 1, 2, 3, 5, 6, 13
// One currency trade, in the three steps of 07 §0: requestTrade (REQUESTED, committed by the
// caller), executeTrade (the provider, outside any transaction), recordTradeResult. The reference
// is derived from the transfer, so however often this runs there is one trade. The tenant of the
// context names who the audit and outbox events belong to; fx.fx_trade is a platform table.
import {
  costAtRate,
  fxTradeTransition,
  type CurrencyCode,
  type FxTradeStatus,
  type Money,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { recordAudit, type AuditDb } from '../audit';
import type { FxTradePort, FxTradeResult } from '../integrations';
import { LedgerService } from '../ledger';

export interface FxTrade {
  readonly id: string;
  readonly clientRef: string;
  readonly status: FxTradeStatus;
  /** Expected cost while REQUESTED; what was actually paid once BOOKED. */
  readonly sell: Money;
  readonly buy: Money;
}

/**
 * Our reference for a trade (rule 5). The first booking keeps `FX-{id}`; the one re-book after a
 * refusal (OQ-77a) is `FX-{id}-2`, a NEW reference, so the first is never reused.
 */
export const fxClientRef = (transferId: string, attempt = 1) =>
  attempt === 1 ? `FX-${transferId}` : `FX-${transferId}-${attempt}`;

/** A transfer's currency is bought at most this many times: the booking and one re-book. */
export const MAX_FX_ATTEMPTS = 2;

/** The trade for a reference, row locked, or null. */
export async function findTrade(
  trx: Transaction<unknown>,
  clientRef: string,
): Promise<FxTrade | null> {
  const { rows } = await sql<{
    id: string;
    status: FxTradeStatus;
    sell: string;
    sell_currency: CurrencyCode;
    buy: string;
    buy_currency: CurrencyCode;
  }>`
    select id, status, sell_minor::text as sell, sell_currency, buy_minor::text as buy, buy_currency
    from fx.fx_trade where client_ref = ${clientRef} for update`.execute(trx);
  const t = rows[0];
  return t
    ? {
        id: t.id,
        clientRef,
        status: t.status,
        sell: { minor: BigInt(t.sell), currency: t.sell_currency },
        buy: { minor: BigInt(t.buy), currency: t.buy_currency },
      }
    : null;
}

async function audit(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  tradeId: string,
  action: string,
  status: FxTradeStatus,
): Promise<void> {
  await recordAudit(
    trx as Transaction<AuditDb>,
    ctx,
    { requestId: 'fx.book', ip: null, userAgent: null },
    { action, targetType: 'fx_trade', targetId: tradeId, after: { status } },
  );
}

/** Step 1: the intent. The caller checked that FX may be bought and holds the transfer's lock. */
export async function requestTrade(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  provider: string,
  order: { readonly clientRef: string; readonly sell: Money; readonly buy: Money },
): Promise<FxTrade> {
  const { clientRef, sell, buy } = order;
  const { rows } = await sql<{ id: string }>`
    insert into fx.fx_trade (provider, client_ref, pair, sell_minor, sell_currency, buy_minor,
      buy_currency)
    values (${provider}, ${clientRef}, ${`${sell.currency}/${buy.currency}`},
      ${sell.minor.toString()}, ${sell.currency}, ${buy.minor.toString()}, ${buy.currency})
    returning id`.execute(trx);
  const id = rows[0]?.id;
  if (!id) throw new Error('fx: the trade was not recorded');
  await audit(trx, ctx, id, 'fx_trade.requested', 'REQUESTED');
  return { id, clientRef, status: 'REQUESTED', sell, buy };
}

/**
 * Step 2, outside any transaction: asks the provider by our reference first, and books only when it
 * has no such trade. With mayBook false it only asks. null: there is nothing to record.
 */
export async function executeTrade(
  port: FxTradePort,
  trade: FxTrade,
  mayBook: boolean,
): Promise<FxTradeResult | null> {
  const known = await port.get(trade.clientRef);
  if (known || !mayBook) return known;
  return port.book({ clientRef: trade.clientRef, sell: trade.sell, buy: trade.buy });
}

/**
 * Step 3: the provider's answer and, when booked, the trade legs: FX_TRADING against FX_PROVIDER in
 * both currencies, a platform journal (10 §3). null: another run recorded it already.
 */
export async function recordTradeResult(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  clientRef: string,
  result: FxTradeResult,
): Promise<FxTrade | null> {
  const trade = await findTrade(trx, clientRef);
  if (!trade || trade.status !== 'REQUESTED') return null;
  // An answer we do not understand is not a refusal: fail the message and ask again.
  if (result.status !== 'BOOKED' && result.status !== 'FAILED') {
    throw new Error('fx: unknown trade status from the provider');
  }
  const move = fxTradeTransition(trade.status, result.status);
  const booked = move.to === 'BOOKED';
  const sell = booked ? costAtRate(trade.buy, result.rate, trade.sell.currency) : trade.sell;
  await sql`
    update fx.fx_trade set status = ${move.to}, provider_trade_id = ${result.providerRef},
      rate = ${booked ? result.rate : null}::numeric, sell_minor = ${sell.minor.toString()},
      booked_at = case when ${booked}::boolean then now() end
    where id = ${trade.id}::uuid`.execute(trx);
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${ctx.tenantId}, 'fx_trade', ${trade.id}, ${move.outboxEvent},
            ${JSON.stringify({ tradeId: trade.id, from: move.from, to: move.to })}::jsonb)`.execute(
    trx,
  );
  await audit(trx, ctx, trade.id, move.outboxEvent, move.to);
  const recorded = { ...trade, status: move.to, sell };
  if (booked) await postTradeLegs(trx, recorded);
  return recorded;
}

async function postTradeLegs(trx: Transaction<unknown>, trade: FxTrade): Promise<void> {
  const { sell, buy } = trade;
  const line = async (
    template: 'FX_TRADING' | 'FX_PROVIDER',
    side: 'DEBIT' | 'CREDIT',
    { minor, currency }: Money,
  ) => ({
    account: await LedgerService.resolvePlatformAccount(trx, template, { currency }),
    side,
    amountMinor: minor,
    currency,
  });
  await LedgerService.postPlatform(trx, {
    idempotencyKey: `FX_TRADE:${trade.id}`,
    eventType: 'FX_TRADE',
    tenantId: null,
    reference: { type: 'fx_trade', id: trade.id },
    lines: [
      await line('FX_TRADING', 'DEBIT', sell),
      await line('FX_PROVIDER', 'CREDIT', sell),
      await line('FX_PROVIDER', 'DEBIT', buy),
      await line('FX_TRADING', 'CREDIT', buy),
    ],
  });
}
