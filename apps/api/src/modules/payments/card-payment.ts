// story: C8-02, C8-04, C8-05, C8-06 · screens M24, M25, W06 · 11 §3 (POST /customer/transfers/{id}/payment,
// card) · 12 §4.2 · BR-PI-03, BR-PI-04, BR-PI-07..10, BR-TR-15 · EC-PI-07, EC-PI-08, EC-PI-13 · rules 3, 5, 6, 9, 11
// Paying by debit card. The caller (the transfer pay step, or a wallet top-up) owns its own record
// and has already checked it can be paid; this owns the payment intent:
//   1. the card: a new hosted-fields token (BIN lookup through the port) or a saved card;
//   2. checks before any money moves: debit only (BR-PI-08, EC-PI-13: refused before 3-D Secure),
//      not expired, not blocked by three declines in 24 h (BR-PI-10), and the first-party name
//      score (BR-PI-04) stored for screening;
//   3. one transaction: the caller's own record is locked and checked and gives the amount (when
//      `amount` is a function, so no other attempt or cancel can slip in between), save the card if asked, a CREATED intent (an abandoned CREATED or
//      REQUIRES_ACTION card intent for the same purpose is cancelled first: the customer is trying
//      another card), audit;
//   4. the acquirer, outside any transaction, with the intent id as the deterministic reference
//      (rule 5). A timeout leaves the intent CREATED, never a second charge (EC-PI-08). The
//      outbox event payment.card_started sets a delayed status check (card-check.ts: getPayment by
//      our reference), and the acquirer's webhooks arrive through the intake (card-webhook.ts);
//   5. one transaction: CAPTURED (funds received, BR-TR-15), REQUIRES_ACTION (3-D Secure redirect)
//      or FAILED with the decline recorded. Each move writes payment.<event> to the outbox.
// The fee never depends on the method (BR-PI-07): the amount comes from the caller's quote.
import {
  AppError,
  cardDeclineBlock,
  cardExpired,
  cardFundingAllowed,
  nameMatchScore,
  type Money,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import { customerLegalName } from '../customers';
import type { CardDetails, CardPaymentResult, CardPort } from '../integrations';
import { encryptField, type TenantKeys } from '../../security';
import { CARD_FIELD, loadCard, saveCard } from './cards';
import { assertReturnUrlAllowed, type ReturnUrlPolicy } from './return-url';
import { lockIntent, moveIntent, recentDeclines, recordDecline } from './intent-moves';

export type CardChoice =
  { readonly token: string; readonly save: boolean } | { readonly cardId: string };

export interface CardPaymentInput {
  readonly purpose: 'TRANSFER' | 'WALLET_TOPUP';
  readonly purposeId: string;
  /** A function runs first inside the transaction that creates the intent: it locks the record
   *  being paid, refuses it if it cannot be paid, and returns what to charge. */
  readonly amount: Money | ((trx: Transaction<unknown>) => Promise<Money>);
  readonly card: CardChoice;
  readonly returnUrl: string;
  /** OQ-73: the page may only be on one of the tenant's verified domains. */
  readonly returnUrlPolicy: ReturnUrlPolicy;
}

/** Settings read by the caller (rule 10): payin.credit and limits.card_declines_block. */
export interface CardPaymentSettings {
  readonly creditAllowed: boolean;
  readonly declinesBeforeBlock: number;
}

export type CardPaymentOutcome =
  | { readonly status: 'CAPTURED'; readonly paymentIntentId: string }
  | {
      readonly status: 'REQUIRES_ACTION';
      readonly paymentIntentId: string;
      readonly redirectUrl: string;
    }
  /** Nothing was taken (M25). retryAfter is set when this card is now blocked (BR-PI-10). */
  | {
      readonly status: 'DECLINED';
      readonly paymentIntentId: string;
      readonly retryAfter: Date | null;
    }
  /** The acquirer did not answer: the intent stays CREATED until the check resolves it (EC-PI-08). */
  | { readonly status: 'PROCESSING'; readonly paymentIntentId: string };

type Run = <T>(fn: (trx: Transaction<unknown>, keys: TenantKeys) => Promise<T>) => Promise<T>;

interface Prepared {
  readonly intentId: string;
  readonly token: string;
  readonly amount: Money;
}

function checkCard(d: CardDetails, settings: CardPaymentSettings, now: Date): void {
  // EC-PI-13: credit and charge cards are refused here, before 3-D Secure (BR-PI-08).
  if (!cardFundingAllowed(d.funding, settings.creditAllowed)) {
    throw new AppError('PAYMENT_METHOD_UNAVAILABLE', { extra: { reason: 'DEBIT_ONLY' } });
  }
  if (cardExpired(d.expMonth, d.expYear, now)) {
    throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'card', code: 'EXPIRED' }] });
  }
}

async function assertNotBlocked(
  trx: Transaction<unknown>,
  fingerprint: string,
  settings: CardPaymentSettings,
  now: Date,
): Promise<void> {
  const block = cardDeclineBlock(
    await recentDeclines(trx, fingerprint),
    now,
    settings.declinesBeforeBlock,
  );
  if (block.blocked) {
    throw new AppError('CARD_TEMPORARILY_BLOCKED', {
      extra: { retryAfter: block.retryAfter.toISOString() },
    });
  }
}

/** Step 3: cancels an abandoned card attempt for the same purpose, then creates the new intent. */
async function prepare(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  port: CardPort,
  input: CardPaymentInput,
  amount: Money,
  card: { token: string; details: CardDetails; savedId: string | null },
  settings: CardPaymentSettings,
  now: Date,
): Promise<Prepared> {
  if (!ctx.customerId) throw new AppError('FORBIDDEN');
  const d = card.details;
  await assertNotBlocked(trx, d.fingerprint, settings, now);

  const { rows: open } = await sql<{ id: string }>`
    select id from payment.payment_intent
    where purpose = ${input.purpose} and purpose_id = ${input.purposeId}::uuid
      and status in ('CREATED', 'REQUIRES_ACTION', 'AUTHORISED')`.execute(trx);
  for (const { id } of open) {
    const intent = await lockIntent(trx, id);
    if (!intent) continue;
    // An authorised payment is money on its way: never replaced (rule 7 spirit, Ops decides).
    if (intent.method !== 'CARD' || intent.status === 'AUTHORISED') {
      throw new AppError('INVALID_STATE_TRANSITION', {
        detail: 'a payment is already in progress',
      });
    }
    await moveIntent(trx, ctx, intent, 'cancelled', 'CANCELLED');
  }

  const savedId =
    card.savedId ??
    ('save' in input.card && input.card.save
      ? await saveCard(trx, ctx, keys, port.provider, card.token, d)
      : null);
  if (card.savedId) {
    await sql`update payment.card_token set last_used_at = now() where id = ${card.savedId}::uuid`.execute(
      trx,
    );
  }

  const ownName = await customerLegalName(trx, keys, ctx.customerId);
  const score = d.cardholderName && ownName ? nameMatchScore(ownName, d.cardholderName) : null;

  const { rows } = await sql<{ id: string }>`
    insert into payment.payment_intent (tenant_id, customer_id, purpose, purpose_id, method, provider,
      amount_minor, currency, payer_name, payer_name_match, card_token_id, card_fingerprint)
    values (${ctx.tenantId}, ${ctx.customerId}, ${input.purpose}, ${input.purposeId}::uuid, 'CARD',
      ${port.provider}, ${amount.minor.toString()}::bigint, ${amount.currency},
      ${d.cardholderName ? encryptField(keys, CARD_FIELD.payerName, d.cardholderName) : null},
      ${score === null ? null : score.toFixed(3)}, ${savedId}, ${d.fingerprint})
    returning id`.execute(trx);
  const intentId = rows[0]?.id;
  if (!intentId) throw new AppError('INTERNAL_ERROR');

  // EC-PI-08: the worker sets a delayed check from this event (card-check.ts), so a payment the
  // acquirer never answers does not stay unconfirmed forever.
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${ctx.tenantId}, 'payment_intent', ${intentId}, 'payment.card_started',
            ${JSON.stringify({ paymentIntentId: intentId, purpose: input.purpose })}::jsonb)`.execute(
    trx,
  );
  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action: 'payment.card_start',
    targetType: 'payment_intent',
    targetId: intentId,
    after: {
      purpose: input.purpose,
      purposeId: input.purposeId,
      amountMinor: amount.minor.toString(),
      currency: amount.currency,
      brand: d.brand,
      last4: d.last4,
      savedCard: savedId !== null,
      nameMatch: score,
    },
  });
  return { intentId, token: card.token, amount };
}

/** Step 5. */
async function settle(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  intentId: string,
  result: CardPaymentResult,
  settings: CardPaymentSettings,
  now: Date,
): Promise<CardPaymentOutcome> {
  const intent = await lockIntent(trx, intentId);
  if (!intent) throw new AppError('INTERNAL_ERROR');
  // A webhook may have got here first (EC-PI-08): report where the intent is now.
  if (intent.status !== 'CREATED') {
    if (intent.status === 'CAPTURED') return { status: 'CAPTURED', paymentIntentId: intentId };
    if (intent.status === 'FAILED')
      return { status: 'DECLINED', paymentIntentId: intentId, retryAfter: null };
    return { status: 'PROCESSING', paymentIntentId: intentId };
  }
  switch (result.status) {
    case 'CAPTURED':
      await moveIntent(trx, ctx, intent, 'captured', 'CAPTURED', {
        providerPaymentId: result.providerPaymentId,
      });
      return { status: 'CAPTURED', paymentIntentId: intentId };
    case 'REQUIRES_ACTION':
      await moveIntent(trx, ctx, intent, 'actionRequired', 'REQUIRES_ACTION', {
        providerPaymentId: result.providerPaymentId,
        redirectUrl: result.redirectUrl,
      });
      return {
        status: 'REQUIRES_ACTION',
        paymentIntentId: intentId,
        redirectUrl: result.redirectUrl,
      };
    case 'DECLINED': {
      // The decline code is kept for support, never returned (BR-PI-10).
      await moveIntent(trx, ctx, intent, 'failed', 'FAILED', {
        providerPaymentId: result.providerPaymentId,
        failureCode: result.declineCode,
      });
      await recordDecline(trx, ctx, intent, result.declineCode);
      const fp = intent.card_fingerprint ?? '';
      const block = cardDeclineBlock(
        await recentDeclines(trx, fp),
        now,
        settings.declinesBeforeBlock,
      );
      return {
        status: 'DECLINED',
        paymentIntentId: intentId,
        retryAfter: block.blocked ? block.retryAfter : null,
      };
    }
  }
}

export async function startCardPayment(
  port: CardPort,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  input: CardPaymentInput,
  settings: CardPaymentSettings,
  run: Run,
  now: () => Date = () => new Date(),
): Promise<CardPaymentOutcome> {
  // OQ-73: refused before anything is created or sent to the acquirer.
  assertReturnUrlAllowed(input.returnUrl, input.returnUrlPolicy);
  // Step 1: a new token is described by the acquirer before any transaction opens.
  let fresh: { token: string; details: CardDetails } | null = null;
  if ('token' in input.card) {
    const details = await port.describeToken(input.card.token);
    if (!details)
      throw new AppError('VALIDATION_FAILED', {
        fields: [{ path: 'card.token', code: 'UNKNOWN' }],
      });
    checkCard(details, settings, now());
    fresh = { token: input.card.token, details };
  }

  const prepared = await run(async (trx, keys) => {
    // First: the caller's lock is taken before any payment intent is locked.
    const amount = typeof input.amount === 'function' ? await input.amount(trx) : input.amount;
    if (amount.minor <= 0n)
      throw new AppError('VALIDATION_FAILED', {
        fields: [{ path: 'amount', code: 'NOT_POSITIVE' }],
      });
    const card =
      fresh !== null
        ? { ...fresh, savedId: null }
        : await (async () => {
            const stored = await loadCard(
              trx,
              keys,
              port.provider,
              (input.card as { cardId: string }).cardId,
            );
            checkCard(stored.details, settings, now());
            return { token: stored.token, details: stored.details, savedId: stored.id };
          })();
    return prepare(trx, keys, ctx, meta, port, input, amount, card, settings, now());
  });

  let result: CardPaymentResult;
  try {
    result = await port.createPayment({
      reference: prepared.intentId,
      amount: prepared.amount,
      token: prepared.token,
      storeCard: 'save' in input.card ? input.card.save : true,
      returnUrl: input.returnUrl,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        msg: 'card acquirer call failed; the payment intent stays CREATED',
        paymentIntentId: prepared.intentId,
        name: error instanceof Error ? error.name : typeof error,
      }),
    );
    return { status: 'PROCESSING', paymentIntentId: prepared.intentId };
  }
  return run((trx) => settle(trx, ctx, prepared.intentId, result, settings, now()));
}
