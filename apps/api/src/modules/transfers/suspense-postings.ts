// story: P3-01 · 10 §3 P-12 · OQ-70 · rules 1, 2, 4
// Money received that funds no transfer goes to suspense so the ledger shows it (OQ-70), and leaves
// suspense when someone matches it. Ledger postings only: finding the money (Task 6), deciding what
// it is and refunding it after 5 business days are the callers' work. These live in the transfers
// module because they must know whether a transfer was funded by the intent (payments cannot read
// transfer.*, and transfers already uses payments).
import { LedgerRejection, RefundRejection, type CurrencyCode } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { customerInTenant } from '../customers';
import { LedgerService } from '../ledger';
import { markIntentRefundWithdrawn, paymentFacts } from '../payments';

/** 10 §2: the ledger's provider code, e.g. mock-card -> MOCK_CARD. */
const providerCode = (provider: string) => provider.toUpperCase().replace(/[^A-Z0-9]+/g, '_');

/** A journal already posted under the key, as a replay: same event and reference, else a caller bug. */
async function replayed(
  trx: Transaction<unknown>,
  tenantId: string,
  key: string,
  eventType: string,
  intentId: string,
): Promise<string | null> {
  const found = await LedgerService.journalByKey(trx, tenantId, key);
  if (!found) return null;
  if (
    found.eventType !== eventType ||
    found.reference.type !== 'payment_intent' ||
    found.reference.id !== intentId
  ) {
    throw new LedgerRejection([{ reason: 'IDEMPOTENCY_KEY_REUSED' }]);
  }
  return found.id;
}

/**
 * True when a transfer was funded by this intent and its pay-in (P-01) is already in the ledger.
 * The transfer the intent is for is locked FOR UPDATE first (payment booking, on-payment.ts, locks
 * the same row before it posts P-01): a suspense post that overlaps a booking waits for it, then
 * sees the funding and refuses, instead of both committing and debiting the clearing account twice.
 * Locking by the intent's own transfer id works before the booking commits, when
 * payment_intent_id is not yet visible.
 */
async function fundedByIntent(
  trx: Transaction<unknown>,
  tenantId: string,
  intent: { readonly id: string; readonly purpose: string; readonly purposeId: string },
  currency: CurrencyCode,
): Promise<boolean> {
  if (intent.purpose !== 'TRANSFER') return false;
  const { rows } = await sql<{ id: string; funded_by_intent: boolean }>`
    select id, payment_intent_id = ${intent.id}::uuid and funds_received_at is not null
      as funded_by_intent
    from transfer.transfer
    where id = ${intent.purposeId}::uuid and tenant_id = ${tenantId}::uuid for update`.execute(trx);
  for (const { id, funded_by_intent: funded } of rows) {
    if (!funded) continue;
    const posted = await LedgerService.referenceTotal(trx, {
      tenantId,
      reference: { type: 'transfer', id },
      template: 'TRANSFER_PAYABLE',
      side: 'CREDIT',
      currency,
      eventTypes: ['PAYIN_SETTLED'],
    });
    if (posted > 0n) return true;
  }
  return false;
}

/** What suspense holds for the intent: every credit less every debit, whatever the event. */
async function inSuspense(
  trx: Transaction<unknown>,
  tenantId: string,
  intentId: string,
  currency: CurrencyCode,
  excludeKey?: string,
): Promise<bigint> {
  const q = (side: 'CREDIT' | 'DEBIT') =>
    LedgerService.referenceTotal(trx, {
      tenantId,
      reference: { type: 'payment_intent', id: intentId },
      template: 'SUSPENSE_UNMATCHED',
      side,
      currency,
      ...(excludeKey && { excludeKey }),
    });
  return (await q('CREDIT')) - (await q('DEBIT'));
}

export interface UnmatchedOptions {
  /** The money has reached the safeguarding account (default: it sits with the provider, as P-01). */
  readonly inSafeguarding?: boolean;
  /**
   * What the acquirer actually captured, when it is not the amount the intent asked for (a wrong
   * amount, EC-PI-05). Omitted = the intent's amount. The ledger shows what was received.
   */
  readonly capturedMinor?: bigint;
}

/**
 * P-12: Dr where the money sits / Cr SUSPENSE_UNMATCHED, for the captured amount. Idempotent by
 * intent. Refused for the intent that funded a transfer whose pay-in is already posted (the money
 * would count twice).
 */
export async function postUnmatchedFunds(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  intentId: string,
  opts: UnmatchedOptions = {},
): Promise<string> {
  const { tenantId } = ctx;
  const key = `UNMATCHED_FUNDS:${intentId}`;
  const intent = await paymentFacts(trx, tenantId, intentId);
  if (!intent) throw new RefundRejection('NO_SUCH_INTENT');
  const again = await replayed(trx, tenantId, key, 'UNMATCHED_FUNDS', intentId);
  if (again) return again;
  if (intent.status !== 'CAPTURED' && intent.status !== 'SETTLED') {
    throw new RefundRejection('NOT_CAPTURED');
  }
  const { currency } = intent.amount;
  const minor = opts.capturedMinor ?? intent.amount.minor;
  if (minor <= 0n) throw new RefundRejection('AMOUNT_NOT_POSITIVE');
  if (await fundedByIntent(trx, tenantId, intent, currency)) {
    throw new RefundRejection('ALREADY_FUNDED_BY_INTENT');
  }
  const received =
    opts.inSafeguarding === true
      ? await LedgerService.resolvePlatformAccount(trx, 'SAFEGUARD_BANK', { currency })
      : await LedgerService.resolvePlatformAccount(trx, 'PAYIN_CLEARING', {
          currency,
          provider: providerCode(intent.provider),
        });
  const suspense = await LedgerService.resolvePlatformAccount(trx, 'SUSPENSE_UNMATCHED', {
    currency,
  });
  return LedgerService.postPlatform(trx, {
    idempotencyKey: key,
    eventType: 'UNMATCHED_FUNDS',
    tenantId,
    reference: { type: 'payment_intent', id: intentId },
    lines: [
      { account: received, side: 'DEBIT', amountMinor: minor, currency },
      { account: suspense, side: 'CREDIT', amountMinor: minor, currency },
    ],
  });
}

/** Where matched money goes: to a transfer (to fund it) or to a customer's wallet. */
export type SuspenseTarget =
  | { readonly kind: 'TRANSFER'; readonly transferId: string }
  | { readonly kind: 'WALLET'; readonly customerId: string };

/**
 * P-12, matched: Dr SUSPENSE_UNMATCHED / Cr TRANSFER_PAYABLE (tenant) or CUSTOMER_WALLET, for what
 * is still in suspense for the intent, once. The journal belongs to the intent; one matched into a
 * transfer says so in its description, so that transfer counts the money as received (a refund of
 * it is then possible). A second match with another key finds nothing left and is refused.
 */
export async function matchSuspense(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  intentId: string,
  target: SuspenseTarget,
): Promise<string> {
  const { tenantId } = ctx;
  const key = `SUSPENSE_MATCHED:${intentId}`;
  // The intent row, like the refund job: a match and a refund of the same money never overlap.
  await sql`select 1 from payment.payment_intent
    where id = ${intentId}::uuid and tenant_id = ${tenantId}::uuid for update`.execute(trx);
  const intent = await paymentFacts(trx, tenantId, intentId);
  if (!intent) throw new RefundRejection('NO_SUCH_INTENT');
  const again = await replayed(trx, tenantId, key, 'SUSPENSE_MATCHED', intentId);
  if (again) return again;
  const { currency } = intent.amount;
  const left = await inSuspense(trx, tenantId, intentId, currency, key);
  if (left <= 0n) throw new RefundRejection('EXCEEDS_UNMATCHED');

  const suspense = await LedgerService.resolvePlatformAccount(trx, 'SUSPENSE_UNMATCHED', {
    currency,
  });
  let to;
  if (target.kind === 'TRANSFER') {
    const { rows } = await sql`
      select 1 from transfer.transfer
      where id = ${target.transferId}::uuid and tenant_id = ${tenantId}::uuid
        and send_currency = ${currency}`.execute(trx);
    if (rows.length === 0) throw new RefundRejection('NO_SUCH_TRANSFER');
    to = await LedgerService.resolvePlatformAccount(trx, 'TRANSFER_PAYABLE', {
      currency,
      tenantId,
    });
  } else {
    if (!(await customerInTenant(trx, tenantId, target.customerId))) {
      throw new RefundRejection('CUSTOMER_NOT_IN_TENANT');
    }
    to = await LedgerService.resolvePlatformAccount(trx, 'CUSTOMER_WALLET', {
      currency,
      tenantId,
      customerId: target.customerId,
    });
  }
  const journalId = await LedgerService.postPlatform(trx, {
    idempotencyKey: key,
    eventType: 'SUSPENSE_MATCHED',
    tenantId,
    reference: { type: 'payment_intent', id: intentId },
    ...(target.kind === 'TRANSFER' && { description: `transfer:${target.transferId}` }),
    lines: [
      { account: suspense, side: 'DEBIT', amountMinor: left, currency },
      { account: to, side: 'CREDIT', amountMinor: left, currency },
    ],
  });
  // P6-02: matched, so no longer on its way back to the payer (REFUND_PENDING -> CAPTURED/SETTLED).
  await markIntentRefundWithdrawn(trx, ctx, intentId);
  return journalId;
}

/** What suspense still holds for an intent (credits less debits). Platform work, same transaction. */
export async function unmatchedLeft(
  trx: Transaction<unknown>,
  tenantId: string,
  intentId: string,
): Promise<bigint> {
  const intent = await paymentFacts(trx, tenantId, intentId);
  if (!intent) throw new RefundRejection('NO_SUCH_INTENT');
  return inSuspense(trx, tenantId, intentId, intent.amount.currency);
}

/** What the payer is still owed on an intent: every credit less every debit on REFUND_PAYABLE. */
export async function owedOn(
  trx: Transaction<unknown>,
  tenantId: string,
  intentId: string,
  currency: CurrencyCode,
): Promise<bigint> {
  const q = (side: 'CREDIT' | 'DEBIT') =>
    LedgerService.referenceTotal(trx, {
      tenantId,
      reference: { type: 'payment_intent', id: intentId },
      template: 'REFUND_PAYABLE',
      side,
      currency,
    });
  return (await q('CREDIT')) - (await q('DEBIT'));
}

/**
 * The payer is owed what is still in suspense (P-12, "unmatched > 5 business days: refund to
 * payer"): Dr SUSPENSE_UNMATCHED / Cr REFUND_PAYABLE, like P-08 with suspense as the source. Posted
 * BEFORE the acquirer is asked, so its existence also proves the refund was attempted (rule 7).
 * Once per intent. Existing accounts only.
 */
export async function postUnmatchedRefundOwed(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  intentId: string,
): Promise<{ journalId: string; amountMinor: bigint }> {
  const { tenantId } = ctx;
  const key = `UNMATCHED_REFUND_OWED:${intentId}`;
  const intent = await paymentFacts(trx, tenantId, intentId);
  if (!intent) throw new RefundRejection('NO_SUCH_INTENT');
  const { currency } = intent.amount;
  const again = await replayed(trx, tenantId, key, 'UNMATCHED_REFUND_OWED', intentId);
  if (again) {
    return { journalId: again, amountMinor: await owedOn(trx, tenantId, intentId, currency) };
  }
  const left = await inSuspense(trx, tenantId, intentId, currency);
  if (left <= 0n) throw new RefundRejection('EXCEEDS_UNMATCHED');
  const suspense = await LedgerService.resolvePlatformAccount(trx, 'SUSPENSE_UNMATCHED', {
    currency,
  });
  const payable = await LedgerService.resolvePlatformAccount(trx, 'REFUND_PAYABLE', {
    currency,
    tenantId,
  });
  const journalId = await LedgerService.postPlatform(trx, {
    idempotencyKey: key,
    eventType: 'UNMATCHED_REFUND_OWED',
    tenantId,
    reference: { type: 'payment_intent', id: intentId },
    lines: [
      { account: suspense, side: 'DEBIT', amountMinor: left, currency },
      { account: payable, side: 'CREDIT', amountMinor: left, currency },
    ],
  });
  return { journalId, amountMinor: left };
}

/**
 * The acquirer paid the payer back: Dr REFUND_PAYABLE / Cr where the money came in (the provider's
 * clearing account, or the safeguarding account when P-12 booked it there). Once per intent.
 */
export async function postUnmatchedRefundSettled(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  intentId: string,
): Promise<string> {
  const { tenantId } = ctx;
  const key = `UNMATCHED_REFUND_SETTLED:${intentId}`;
  const intent = await paymentFacts(trx, tenantId, intentId);
  if (!intent) throw new RefundRejection('NO_SUCH_INTENT');
  const again = await replayed(trx, tenantId, key, 'UNMATCHED_REFUND_SETTLED', intentId);
  if (again) return again;
  const { currency } = intent.amount;
  const owed = await owedOn(trx, tenantId, intentId, currency);
  if (owed <= 0n) throw new RefundRejection('SETTLED_EXCEEDS_OWED');
  const inBank = await LedgerService.referenceTotal(trx, {
    tenantId,
    reference: { type: 'payment_intent', id: intentId },
    template: 'SAFEGUARD_BANK',
    side: 'DEBIT',
    currency,
    eventTypes: ['UNMATCHED_FUNDS'],
  });
  const source =
    inBank > 0n
      ? await LedgerService.resolvePlatformAccount(trx, 'SAFEGUARD_BANK', { currency })
      : await LedgerService.resolvePlatformAccount(trx, 'PAYIN_CLEARING', {
          currency,
          provider: providerCode(intent.provider),
        });
  const payable = await LedgerService.resolvePlatformAccount(trx, 'REFUND_PAYABLE', {
    currency,
    tenantId,
  });
  return LedgerService.postPlatform(trx, {
    idempotencyKey: key,
    eventType: 'UNMATCHED_REFUND_SETTLED',
    tenantId,
    reference: { type: 'payment_intent', id: intentId },
    lines: [
      { account: payable, side: 'DEBIT', amountMinor: owed, currency },
      { account: source, side: 'CREDIT', amountMinor: owed, currency },
    ],
  });
}
