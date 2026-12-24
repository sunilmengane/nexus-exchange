// story: P3-01 · 10 §3 P-08, P-09 · BR-RF-04, BR-RF-05, BR-RF-07, BR-RF-09 · OQ-78 · rules 1, 2
// The refund journals as pure plans: which template, side and amount, never I/O. The service turns
// a plan into accounts and posts it. Money is bigint minor units; the value of a position at a rate
// goes through costAtRate and revenue shares through shareOf (BR-MN-03), nothing else rounds.
import { costAtRate, shareOf, type CurrencyCode } from '../money';
import type { AccountTemplate, EntrySide } from './chart';

export const REFUND_REJECTION_REASONS = [
  'NO_SUCH_TRANSFER',
  'NOTHING_RECEIVED',
  'NOT_FUNDED',
  'ALREADY_FX_BOOKED',
  'NOT_FX_BOOKED',
  'AMOUNT_NOT_POSITIVE',
  'EXCEEDS_RECEIVED',
  'PARTIAL_NOT_ALLOWED',
  'BAD_PLAN',
  'NO_SUCH_INTENT',
  'NOT_CAPTURED',
  'EXCEEDS_UNMATCHED',
  'SETTLED_EXCEEDS_OWED',
  'PAYOUT_COMPLETED',
  'REFUND_NOT_ALLOWED_STATE',
  'CUSTOMER_NOT_IN_TENANT',
  'ALREADY_FUNDED_BY_INTENT',
] as const;
export type RefundRejectionReason = (typeof REFUND_REJECTION_REASONS)[number];

/** A refund or suspense posting the ledger must not make. Nothing was posted. */
export class RefundRejection extends Error {
  constructor(readonly reason: RefundRejectionReason) {
    super(`Refund posting refused: ${reason}`);
    this.name = 'RefundRejection';
  }
}

/** One line of a plan. `tenant` lines go to the transfer's tenant account of that template. */
export interface PlannedLine {
  readonly template: AccountTemplate;
  readonly side: EntrySide;
  readonly amountMinor: bigint;
  readonly currency: CurrencyCode;
  readonly tenant: boolean;
}

const line = (
  template: AccountTemplate,
  side: EntrySide,
  amountMinor: bigint,
  currency: CurrencyCode,
  tenant = false,
): PlannedLine => ({ template, side, amountMinor, currency, tenant });

export interface RefundBeforeFxInput {
  /** What the transfer's customer paid in, per the ledger (credits to TRANSFER_PAYABLE). */
  readonly receivedMinor: bigint;
  /** What earlier refunds of this transfer already took out (credits to REFUND_PAYABLE). */
  readonly refundedMinor: bigint;
  readonly currency: CurrencyCode;
  /** BR-RF-07: a part; omitted = everything still refundable. */
  readonly amountMinor?: bigint;
}

/** What may still be refunded, and how much is asked; rejects anything beyond what was received. */
function refundAmount(
  receivedMinor: bigint,
  refundedMinor: bigint,
  amountMinor: bigint | undefined,
): bigint {
  if (receivedMinor <= 0n) throw new RefundRejection('NOTHING_RECEIVED');
  const left = receivedMinor - refundedMinor;
  if (left <= 0n) throw new RefundRejection('EXCEEDS_RECEIVED');
  const amount = amountMinor ?? left;
  if (amount <= 0n) throw new RefundRejection('AMOUNT_NOT_POSITIVE');
  if (amount > left) throw new RefundRejection('EXCEEDS_RECEIVED');
  return amount;
}

/** P-08: the customer's money, not yet converted, becomes a refund owed to them. */
export function planRefundBeforeFx(input: RefundBeforeFxInput): PlannedLine[] {
  const { currency } = input;
  const amount = refundAmount(input.receivedMinor, input.refundedMinor, input.amountMinor);
  return [
    line('TRANSFER_PAYABLE', 'DEBIT', amount, currency, true),
    line('REFUND_PAYABLE', 'CREDIT', amount, currency, true),
  ];
}

export interface RefundAfterFxInput {
  /** BR-RF-04 provider or our fault, BR-RF-05 the customer's fault. */
  readonly fault: 'PROVIDER' | 'CUSTOMER';
  readonly receivedMinor: bigint;
  readonly refundedMinor: bigint;
  readonly sendCurrency: CurrencyCode;
  /** The amount owed to the recipient (PAYOUT_PAYABLE) and its currency. */
  readonly receiveMinor: bigint;
  readonly receiveCurrency: CurrencyCode;
  /** What earlier refunds already took off PAYOUT_PAYABLE and DEFERRED_REVENUE. */
  readonly releasedReceiveMinor: bigint;
  readonly deferredRevenueMinor: bigint;
  readonly releasedDeferredMinor: bigint;
  /** The fee of the quote: refunded in a customer-fault refund only when `refundFee` says so. */
  readonly feeMinor: bigint;
  /**
   * The refund-time rate (receive units per 1 send unit). BR-RF-04: values the naira position taken
   * back by the Client (the provider-side rate of the day). BR-RF-05: the customer's current sell
   * rate, which also sets the refund. OQ-78 / OQ-85: cost = receive / rate, half-even.
   */
  readonly rateAtRefund: string;
  /**
   * BR-RF-05 only: the rate that values the naira position in FX_TRADING (the provider-side rate of
   * the day). Defaults to `rateAtRefund`; give it so the slippage line shows the real gain.
   */
  readonly positionRate?: string;
  /** BR-RF-05 only: refund the fee too ("fee per config", OQ-17). Default true: fee refunded. */
  readonly refundFee?: boolean;
  /** BR-RF-07, provider fault only: a part of what is still refundable. */
  readonly amountMinor?: bigint;
}

/**
 * P-09: the money is already converted; the naira stays with the Client as a treasury position
 * (FX_TRADING), the revenue deferred for the transfer is reversed (BR-RF-09, in proportion to the
 * amount refunded, computed on the running total so the parts add up exactly) and the customer is
 * owed the refund. What is left over, in either direction, is slippage (OQ-78: no rounding line).
 */
export function planRefundAfterFx(input: RefundAfterFxInput): PlannedLine[] {
  const { sendCurrency: ccy, receiveCurrency: rcv, receivedMinor: received } = input;
  const customer = input.fault === 'CUSTOMER';
  if (customer && (input.amountMinor !== undefined || input.refundedMinor !== 0n)) {
    // BR-RF-05 refunds the whole position once, at the current rate.
    throw new RefundRejection('PARTIAL_NOT_ALLOWED');
  }

  let refund: bigint;
  let deferred: bigint;
  let position: bigint;
  if (customer) {
    if (received <= 0n) throw new RefundRejection('NOTHING_RECEIVED');
    position = input.receiveMinor - input.releasedReceiveMinor;
    deferred = input.deferredRevenueMinor - input.releasedDeferredMinor;
    const atRate = costAtRate({ minor: position, currency: rcv }, input.rateAtRefund, ccy).minor;
    refund = atRate + (input.refundFee === false ? 0n : input.feeMinor);
    if (refund > received) throw new RefundRejection('EXCEEDS_RECEIVED');
    if (refund <= 0n) throw new RefundRejection('AMOUNT_NOT_POSITIVE');
  } else {
    refund = refundAmount(received, input.refundedMinor, input.amountMinor);
    const after = input.refundedMinor + refund;
    deferred = shareOf(input.deferredRevenueMinor, after, received) - input.releasedDeferredMinor;
    position = shareOf(input.receiveMinor, after, received) - input.releasedReceiveMinor;
    if (deferred < 0n || position < 0n) throw new RefundRejection('BAD_PLAN');
  }

  const valueRate = customer ? (input.positionRate ?? input.rateAtRefund) : input.rateAtRefund;
  const value = costAtRate({ minor: position, currency: rcv }, valueRate, ccy).minor;
  const lines: PlannedLine[] = [];
  const add = (l: PlannedLine) => {
    if (l.amountMinor > 0n) lines.push(l);
  };
  add(line('PAYOUT_PAYABLE', 'DEBIT', position, rcv, true));
  add(line('FX_TRADING', 'CREDIT', position, rcv));
  add(line('DEFERRED_REVENUE', 'DEBIT', deferred, ccy, true));
  add(line('FX_TRADING', 'DEBIT', value, ccy));
  add(line('REFUND_PAYABLE', 'CREDIT', refund, ccy, true));
  // Debits less credits so far: positive means the Client gains, so the balancing line is a credit.
  const gain = deferred + value - refund;
  if (gain > 0n) add(line('EXP_FX_SLIPPAGE', 'CREDIT', gain, ccy));
  else add(line('EXP_FX_SLIPPAGE', 'DEBIT', -gain, ccy));
  return lines;
}
