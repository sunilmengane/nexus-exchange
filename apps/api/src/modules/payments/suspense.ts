// story: P3-01 · 10 §3 P-12 · OQ-70 · rules 1, 2, 4
// Money received that funds no transfer goes to suspense so the ledger shows it (OQ-70), and leaves
// suspense when someone matches it. Ledger postings only: finding the money (Task 6), deciding what
// it is and refunding it after 5 business days are the callers' work. The caller must only use an
// intent that did NOT fund its transfer (P-01 was not posted for it), or the money counts twice.
import { RefundRejection } from '@nexus/core';
import type { CurrencyCode } from '@nexus/core';
import { type TenantContext, type Transaction } from '@nexus/db';
import { LedgerService } from '../ledger';
import { paymentFacts } from './queries';

/** 10 §2: the ledger's provider code, e.g. mock-card -> MOCK_CARD. */
const providerCode = (provider: string) => provider.toUpperCase().replace(/[^A-Z0-9]+/g, '_');

const unmatched = (
  trx: Transaction<unknown>,
  tenantId: string,
  intentId: string,
  currency: CurrencyCode,
  side: 'CREDIT' | 'DEBIT',
  eventType: string,
  excludeKey?: string,
) =>
  LedgerService.referenceTotal(trx, {
    tenantId,
    reference: { type: 'payment_intent', id: intentId },
    template: 'SUSPENSE_UNMATCHED',
    side,
    currency,
    eventTypes: [eventType],
    ...(excludeKey && { excludeKey }),
  });

/**
 * P-12: Dr where the money sits / Cr SUSPENSE_UNMATCHED, for the captured amount of the intent.
 * The money sits with the provider until swept (PAYIN_CLEARING, as P-01 does) unless the caller
 * says it has reached the safeguarding account. Idempotent by intent.
 */
export async function postUnmatchedFunds(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  intentId: string,
  opts: { readonly inSafeguarding?: boolean } = {},
): Promise<string> {
  const intent = await paymentFacts(trx, ctx.tenantId, intentId);
  if (!intent) throw new RefundRejection('NO_SUCH_INTENT');
  if (intent.status !== 'CAPTURED' && intent.status !== 'SETTLED') {
    throw new RefundRejection('NOT_CAPTURED');
  }
  const { minor, currency } = intent.amount;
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
    idempotencyKey: `UNMATCHED_FUNDS:${intentId}`,
    eventType: 'UNMATCHED_FUNDS',
    tenantId: ctx.tenantId,
    reference: { type: 'payment_intent', id: intentId },
    lines: [
      { account: received, side: 'DEBIT', amountMinor: minor, currency },
      { account: suspense, side: 'CREDIT', amountMinor: minor, currency },
    ],
  });
}

/** Where matched money goes: to a transfer (to fund it) or to the customer's wallet. */
export type SuspenseTarget =
  { readonly kind: 'TRANSFER' } | { readonly kind: 'WALLET'; readonly customerId: string };

/**
 * P-12, matched: Dr SUSPENSE_UNMATCHED / Cr TRANSFER_PAYABLE (tenant) or CUSTOMER_WALLET, for what
 * is still unmatched on the intent, once. A second match with another key finds nothing left and
 * is refused; a replay of the same key returns the same journal.
 */
export async function matchSuspense(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  intentId: string,
  target: SuspenseTarget,
): Promise<string> {
  const { tenantId } = ctx;
  const intent = await paymentFacts(trx, tenantId, intentId);
  if (!intent) throw new RefundRejection('NO_SUCH_INTENT');
  const { currency } = intent.amount;
  const key = `SUSPENSE_MATCHED:${intentId}`;
  const left =
    (await unmatched(trx, tenantId, intentId, currency, 'CREDIT', 'UNMATCHED_FUNDS')) -
    (await unmatched(trx, tenantId, intentId, currency, 'DEBIT', 'SUSPENSE_MATCHED', key));
  if (left <= 0n) throw new RefundRejection('EXCEEDS_UNMATCHED');

  const suspense = await LedgerService.resolvePlatformAccount(trx, 'SUSPENSE_UNMATCHED', {
    currency,
  });
  const to =
    target.kind === 'TRANSFER'
      ? await LedgerService.resolvePlatformAccount(trx, 'TRANSFER_PAYABLE', { currency, tenantId })
      : await LedgerService.resolvePlatformAccount(trx, 'CUSTOMER_WALLET', {
          currency,
          tenantId,
          customerId: target.customerId,
        });
  return LedgerService.postPlatform(trx, {
    idempotencyKey: key,
    eventType: 'SUSPENSE_MATCHED',
    tenantId,
    reference: { type: 'payment_intent', id: intentId },
    lines: [
      { account: suspense, side: 'DEBIT', amountMinor: left, currency },
      { account: to, side: 'CREDIT', amountMinor: left, currency },
    ],
  });
}
