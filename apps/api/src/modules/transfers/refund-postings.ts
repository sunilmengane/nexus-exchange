// story: P3-01 · 10 §3 P-08, P-09 and the settlement of a refund · BR-RF-04, BR-RF-05, BR-RF-07,
// BR-RF-09 · OQ-78, OQ-85 · rules 1, 2, 4
// The ledger side of a refund, nothing else: no state change, no outbox event, no provider call
// (the refund flow, Task 5, does those around these calls). Each function runs in the caller's
// platform transaction, locks the transfer row, works out what is still refundable from the ledger
// itself (what was received and what earlier refunds already took), plans the journal in
// packages/core and posts it once: the idempotency key makes a repeat return the same journal.
//
// Keys: `{EVENT}:{transferId}[:{attempt}]`, e.g. REFUND_BEFORE_FX:{id}, REFUND_AFTER_FX:{id}:2,
// REFUND_SETTLED:{id}:RF-1. One key = one refund (a partial refund needs its own attempt suffix).
import {
  RefundRejection,
  planRefundAfterFx,
  planRefundBeforeFx,
  type CurrencyCode,
  type EntrySide,
  type JournalLine,
  type PlannedLine,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { LedgerService } from '../ledger';
import { quoteRevenue } from '../pricing';

const REFUNDING = ['REFUND_BEFORE_FX', 'REFUND_AFTER_FX'];

interface TransferFacts {
  readonly customerId: string;
  readonly quoteId: string;
  readonly fundsReceived: boolean;
  readonly fxBooked: boolean;
  readonly sendCurrency: CurrencyCode;
  readonly receiveMinor: bigint;
  readonly receiveCurrency: CurrencyCode;
}

/** The transfer, row locked, for this tenant only (workers see every tenant). */
async function lockTransfer(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
): Promise<TransferFacts> {
  const { rows } = await sql<{
    customer_id: string;
    quote_id: string;
    funded: boolean;
    booked: boolean;
    send_currency: CurrencyCode;
    receive: string;
    receive_currency: CurrencyCode;
  }>`
    select customer_id, quote_id, funds_received_at is not null as funded,
      fx_booked_at is not null as booked, send_currency, receive_minor::text as receive,
      receive_currency
    from transfer.transfer
    where id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid for update`.execute(trx);
  const t = rows[0];
  if (!t) throw new RefundRejection('NO_SUCH_TRANSFER');
  return {
    customerId: t.customer_id,
    quoteId: t.quote_id,
    fundsReceived: t.funded,
    fxBooked: t.booked,
    sendCurrency: t.send_currency,
    receiveMinor: BigInt(t.receive),
    receiveCurrency: t.receive_currency,
  };
}

/** One side of a template's ledger total for this transfer, leaving out the journal being replayed. */
function total(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
  idemKey: string,
  template: Parameters<typeof LedgerService.referenceTotal>[1]['template'],
  side: EntrySide,
  currency: CurrencyCode,
  eventTypes?: readonly string[],
): Promise<bigint> {
  return LedgerService.referenceTotal(trx, {
    tenantId,
    reference: { type: 'transfer', id: transferId },
    template,
    side,
    currency,
    ...(eventTypes && { eventTypes }),
    excludeKey: idemKey,
  });
}

async function toJournalLines(
  trx: Transaction<unknown>,
  tenantId: string,
  plan: readonly PlannedLine[],
): Promise<JournalLine[]> {
  const lines: JournalLine[] = [];
  for (const l of plan) {
    lines.push({
      account: await LedgerService.resolvePlatformAccount(trx, l.template, {
        currency: l.currency,
        ...(l.tenant && { tenantId }),
      }),
      side: l.side,
      amountMinor: l.amountMinor,
      currency: l.currency,
    });
  }
  return lines;
}

export interface PostedRefund {
  readonly journalId: string;
  /** What the customer is now owed by this posting (the credit to REFUND_PAYABLE). */
  readonly refundMinor: bigint;
  readonly currency: CurrencyCode;
}

async function postPlan(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
  idemKey: string,
  eventType: string,
  plan: readonly PlannedLine[],
  currency: CurrencyCode,
): Promise<PostedRefund> {
  const journalId = await LedgerService.postPlatform(trx, {
    idempotencyKey: idemKey,
    eventType,
    tenantId: ctx.tenantId,
    reference: { type: 'transfer', id: transferId },
    lines: await toJournalLines(trx, ctx.tenantId, plan),
  });
  const refundMinor = plan
    .filter((l) => l.template === 'REFUND_PAYABLE' && l.side === 'CREDIT')
    .reduce((sum, l) => sum + l.amountMinor, 0n);
  return { journalId, refundMinor, currency };
}

/**
 * P-08: a refund of money not yet converted (cancel, compliance reject, underpaid timeout):
 * Dr TRANSFER_PAYABLE / Cr REFUND_PAYABLE. Without `amountMinor` it refunds everything still
 * refundable; BR-RF-07 a part. Refused beyond what was received.
 */
export async function postRefundBeforeFx(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
  idemKey: string,
  opts: { readonly amountMinor?: bigint } = {},
): Promise<PostedRefund> {
  const { tenantId } = ctx;
  const t = await lockTransfer(trx, tenantId, transferId);
  if (!t.fundsReceived) throw new RefundRejection('NOT_FUNDED');
  if (t.fxBooked) throw new RefundRejection('ALREADY_FX_BOOKED');
  const ccy = t.sendCurrency;
  const plan = planRefundBeforeFx({
    receivedMinor: await total(
      trx,
      tenantId,
      transferId,
      idemKey,
      'TRANSFER_PAYABLE',
      'CREDIT',
      ccy,
    ),
    refundedMinor: await total(
      trx,
      tenantId,
      transferId,
      idemKey,
      'REFUND_PAYABLE',
      'CREDIT',
      ccy,
      REFUNDING,
    ),
    currency: ccy,
    ...(opts.amountMinor !== undefined && { amountMinor: opts.amountMinor }),
  });
  return postPlan(trx, ctx, transferId, idemKey, 'REFUND_BEFORE_FX', plan, ccy);
}

export type RefundAfterFxOptions =
  /** BR-RF-04: provider or our fault, the customer gets everything back (or a part, BR-RF-07). */
  | { readonly fault?: 'PROVIDER'; readonly amountMinor?: bigint }
  /** BR-RF-05: the customer's fault; `refundFee` is the setting "fee per config" (no default). */
  | { readonly fault: 'CUSTOMER'; readonly refundFee: boolean };

/**
 * P-09: a refund of money already converted. `rateAtRefund` is the rate of the day (receive units
 * per 1 send unit, a decimal string): the provider-side rate that values the naira position the
 * Client takes back (BR-RF-04), or the customer's current sell rate that also sets the refund
 * (BR-RF-05). The deferred revenue of the transfer is reversed in the same journal (BR-RF-09).
 */
export async function postRefundAfterFx(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
  idemKey: string,
  rateAtRefund: string,
  opts: RefundAfterFxOptions = {},
): Promise<PostedRefund> {
  const { tenantId } = ctx;
  const t = await lockTransfer(trx, tenantId, transferId);
  if (!t.fundsReceived) throw new RefundRejection('NOT_FUNDED');
  if (!t.fxBooked) throw new RefundRejection('NOT_FX_BOOKED');
  const quote = await quoteRevenue(trx, tenantId, t.quoteId);
  if (!quote) throw new RefundRejection('BAD_PLAN');
  const send = t.sendCurrency;
  const receive = t.receiveCurrency;
  const plan = planRefundAfterFx({
    fault: opts.fault ?? 'PROVIDER',
    receivedMinor: await total(
      trx,
      tenantId,
      transferId,
      idemKey,
      'TRANSFER_PAYABLE',
      'CREDIT',
      send,
    ),
    refundedMinor: await total(
      trx,
      tenantId,
      transferId,
      idemKey,
      'REFUND_PAYABLE',
      'CREDIT',
      send,
      REFUNDING,
    ),
    sendCurrency: send,
    receiveMinor: t.receiveMinor,
    receiveCurrency: receive,
    releasedReceiveMinor: await total(
      trx,
      tenantId,
      transferId,
      idemKey,
      'PAYOUT_PAYABLE',
      'DEBIT',
      receive,
      ['REFUND_AFTER_FX'],
    ),
    deferredRevenueMinor: quote.feeMinor + quote.tenantFxRevenueMinor + quote.clientFxRevenueMinor,
    releasedDeferredMinor: await total(
      trx,
      tenantId,
      transferId,
      idemKey,
      'DEFERRED_REVENUE',
      'DEBIT',
      send,
      ['REFUND_AFTER_FX'],
    ),
    feeMinor: quote.feeMinor,
    rateAtRefund,
    ...(opts.fault === 'CUSTOMER'
      ? { refundFee: opts.refundFee }
      : opts.amountMinor !== undefined && { amountMinor: opts.amountMinor }),
  });
  return postPlan(trx, ctx, transferId, idemKey, 'REFUND_AFTER_FX', plan, send);
}

/** Where a settled refund's money came from: the safeguarding account, or the customer's wallet. */
export type RefundDestination = 'SAFEGUARD_BANK' | 'CUSTOMER_WALLET';

/**
 * The refund is paid: Dr REFUND_PAYABLE / Cr SAFEGUARD_BANK (the money left to the original
 * account, BR-RF-06) or Cr CUSTOMER_WALLET (the customer chose their wallet). Without `amountMinor`
 * it settles everything still owed; refused beyond what the transfer's refunds created.
 */
export async function postRefundSettled(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
  idemKey: string,
  to: RefundDestination,
  opts: { readonly amountMinor?: bigint } = {},
): Promise<PostedRefund> {
  const { tenantId } = ctx;
  const t = await lockTransfer(trx, tenantId, transferId);
  const ccy = t.sendCurrency;
  const owed =
    (await total(trx, tenantId, transferId, idemKey, 'REFUND_PAYABLE', 'CREDIT', ccy, REFUNDING)) -
    (await total(trx, tenantId, transferId, idemKey, 'REFUND_PAYABLE', 'DEBIT', ccy, [
      'REFUND_SETTLED',
    ]));
  const amount = opts.amountMinor ?? owed;
  if (amount <= 0n)
    throw new RefundRejection(owed <= 0n ? 'SETTLED_EXCEEDS_OWED' : 'AMOUNT_NOT_POSITIVE');
  if (amount > owed) throw new RefundRejection('SETTLED_EXCEEDS_OWED');

  const payable = await LedgerService.resolvePlatformAccount(trx, 'REFUND_PAYABLE', {
    currency: ccy,
    tenantId,
  });
  const paidFrom =
    to === 'SAFEGUARD_BANK'
      ? await LedgerService.resolvePlatformAccount(trx, 'SAFEGUARD_BANK', { currency: ccy })
      : await LedgerService.resolvePlatformAccount(trx, 'CUSTOMER_WALLET', {
          currency: ccy,
          tenantId,
          customerId: t.customerId,
        });
  const journalId = await LedgerService.postPlatform(trx, {
    idempotencyKey: idemKey,
    eventType: 'REFUND_SETTLED',
    tenantId,
    reference: { type: 'transfer', id: transferId },
    lines: [
      { account: payable, side: 'DEBIT', amountMinor: amount, currency: ccy },
      { account: paidFrom, side: 'CREDIT', amountMinor: amount, currency: ccy },
    ],
  });
  return { journalId, refundMinor: amount, currency: ccy };
}
