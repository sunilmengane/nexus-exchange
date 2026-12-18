// story: P4-01 · 10 §3 P-03 · BR-FX-06 · rules 1, 2 · A booked trade allocated to one transfer: the
// customer's money becomes the amount owed to the recipient, deferred revenue, the cost of the
// currency and the slippage between the quoted and the executed rate (10 §3, the worked example).
import type { AccountTemplate, CurrencyCode, EntrySide, JournalLine } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';
import { LedgerService } from '../ledger';
import type { FxTrade } from './book-fx';

export interface TradeAllocation {
  readonly tenantId: string;
  readonly transferId: string;
  readonly trade: FxTrade;
  /** What the customer paid for the transfer, in the sold currency. */
  readonly totalMinor: bigint;
  /** Fee plus both FX margins, fixed on the quote. */
  readonly deferredRevenueMinor: bigint;
}

export async function allocateTrade(trx: Transaction<unknown>, a: TradeAllocation): Promise<void> {
  const { tenantId, transferId, trade } = a;
  const { sell, buy } = trade;
  const tenant = { tenantId };
  const line = async (
    template: AccountTemplate,
    side: EntrySide,
    amountMinor: bigint,
    currency: CurrencyCode,
    dims: { tenantId?: string } = {},
  ): Promise<JournalLine> => ({
    account: await LedgerService.resolvePlatformAccount(trx, template, { currency, ...dims }),
    side,
    amountMinor,
    currency,
  });

  // Positive: the currency cost less than quoted (a gain). The Client bears it either way.
  const slippage = a.totalMinor - a.deferredRevenueMinor - sell.minor;
  const lines = [
    await line('TRANSFER_PAYABLE', 'DEBIT', a.totalMinor, sell.currency, tenant),
    await line('FX_TRADING', 'CREDIT', sell.minor, sell.currency),
    await line('FX_TRADING', 'DEBIT', buy.minor, buy.currency),
    await line('PAYOUT_PAYABLE', 'CREDIT', buy.minor, buy.currency, tenant),
  ];
  if (a.deferredRevenueMinor > 0n) {
    lines.push(
      await line('DEFERRED_REVENUE', 'CREDIT', a.deferredRevenueMinor, sell.currency, tenant),
    );
  }
  if (slippage > 0n) {
    lines.push(await line('EXP_FX_SLIPPAGE', 'CREDIT', slippage, sell.currency));
  } else if (slippage < 0n) {
    lines.push(await line('EXP_FX_SLIPPAGE', 'DEBIT', -slippage, sell.currency));
  }

  await sql`
    insert into fx.fx_trade_allocation (fx_trade_id, transfer_id, tenant_id, sell_minor, buy_minor)
    values (${trade.id}, ${transferId}, ${tenantId}, ${sell.minor.toString()},
      ${buy.minor.toString()})`.execute(trx);
  await LedgerService.postPlatform(trx, {
    idempotencyKey: `FX_BOOKED:${transferId}`,
    eventType: 'FX_BOOKED',
    tenantId,
    reference: { type: 'transfer', id: transferId },
    lines,
  });
}
