// story: P6-01, C8-02 · rule 3 · 07 §2 · Moves a payment intent through the state machine: the
// database guard refuses any other move and checks the version (optimistic locking), writes the
// history; this writes the outbox event in the same transaction. Other modules (transfers, wallet)
// react to the outbox events, e.g. payment.captured with purpose TRANSFER -> fundsSettled.
import { AppError, paymentIntentTransition, type PaymentIntentStatus } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';

export interface IntentRow {
  readonly id: string;
  readonly customer_id: string;
  readonly purpose: 'TRANSFER' | 'WALLET_TOPUP';
  readonly purpose_id: string;
  readonly method: string;
  readonly provider: string;
  readonly status: PaymentIntentStatus;
  readonly amount_minor: string;
  readonly currency: string;
  readonly card_fingerprint: string | null;
  readonly version: number;
}

export async function lockIntent(trx: Transaction<unknown>, id: string): Promise<IntentRow | null> {
  const { rows } = await sql<IntentRow>`
    select id, customer_id, purpose, purpose_id, method, provider, status,
           amount_minor::text as amount_minor, currency, card_fingerprint, version
    from payment.payment_intent where id = ${id}::uuid for update`.execute(trx);
  return rows[0] ?? null;
}

export interface IntentPatch {
  readonly providerPaymentId?: string;
  readonly redirectUrl?: string;
  readonly failureCode?: string;
}

export async function moveIntent(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  intent: IntentRow,
  event: string,
  to: PaymentIntentStatus,
  patch: IntentPatch = {},
): Promise<IntentRow> {
  const t = paymentIntentTransition(intent.status, event, to);
  const { rows } = await sql<{ version: number }>`
    update payment.payment_intent set
      status = ${to},
      version = version + 1,
      provider_payment_id = coalesce(provider_payment_id, ${patch.providerPaymentId ?? null}),
      redirect_url = coalesce(${patch.redirectUrl ?? null}, redirect_url),
      failure_code = coalesce(${patch.failureCode ?? null}, failure_code),
      captured_at = case when ${to} = 'CAPTURED' and captured_at is null then now() else captured_at end
    where id = ${intent.id}::uuid and version = ${intent.version}
    returning version`.execute(trx);
  const version = rows[0]?.version;
  if (version === undefined) throw new AppError('CONFLICT_VERSION');
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${ctx.tenantId}, 'payment_intent', ${intent.id}, ${t.outboxEvent},
            ${JSON.stringify({
              paymentIntentId: intent.id,
              purpose: intent.purpose,
              purposeId: intent.purpose_id,
              method: intent.method,
              amount: { amountMinor: intent.amount_minor, currency: intent.currency },
              from: intent.status,
              to,
            })}::jsonb)`.execute(trx);
  return { ...intent, status: to, version };
}

/** BR-PI-10: records a decline against the card's fingerprint (insert-only, one per intent). */
export async function recordDecline(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  intent: IntentRow,
  declineCode: string,
): Promise<void> {
  if (!intent.card_fingerprint) return;
  await sql`
    insert into payment.card_decline (tenant_id, customer_id, fingerprint, payment_intent_id, decline_code)
    values (${ctx.tenantId}, ${intent.customer_id}, ${intent.card_fingerprint}, ${intent.id},
            ${declineCode.slice(0, 100)})
    on conflict (payment_intent_id) do nothing`.execute(trx);
}

/** The fingerprint's declines of the last 48 h (enough for a 24 h window and a 24 h block). */
export async function recentDeclines(
  trx: Transaction<unknown>,
  fingerprint: string,
): Promise<Date[]> {
  const { rows } = await sql<{ at: Date }>`
    select at from payment.card_decline
    where fingerprint = ${fingerprint} and at > now() - interval '48 hours'`.execute(trx);
  return rows.map((r) => new Date(r.at));
}

/**
 * P6-02: an unmatched capture is on its way back to the payer (CAPTURED or SETTLED to REFUND_PENDING,
 * the `refundRequested` event). From then on it no longer counts as a live payment for its transfer
 * (hasLivePayment), so the customer can pay again or the transfer can expire. A repeat is a no-op.
 */
export async function markIntentRefunding(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  intentId: string,
): Promise<void> {
  const intent = await lockIntent(trx, intentId);
  if (!intent || (intent.status !== 'CAPTURED' && intent.status !== 'SETTLED')) return;
  await moveIntent(trx, ctx, intent, 'refundRequested', 'REFUND_PENDING');
}

/** The acquirer paid the unmatched capture back: REFUND_PENDING to REFUNDED. A repeat is a no-op. */
export async function markIntentRefunded(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  intentId: string,
): Promise<void> {
  const intent = await lockIntent(trx, intentId);
  if (!intent || intent.status !== 'REFUND_PENDING') return;
  await moveIntent(trx, ctx, intent, 'refunded', 'REFUNDED');
}

/**
 * P6-02: unmatched money that was on its way back was matched by Ops instead (matchSuspense): the
 * refund is withdrawn, REFUND_PENDING back to where the intent was before (CAPTURED or SETTLED, the
 * `refundRejected` event). Any other state is left alone; a repeat is a no-op.
 */
export async function markIntentRefundWithdrawn(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  intentId: string,
): Promise<void> {
  const intent = await lockIntent(trx, intentId);
  if (!intent || intent.status !== 'REFUND_PENDING') return;
  const { rows } = await sql<{ from_status: string | null }>`
    select from_status from payment.payment_intent_status_history
    where payment_intent_id = ${intentId}::uuid and tenant_id = ${ctx.tenantId}::uuid
      and to_status = 'REFUND_PENDING'
    order by id desc limit 1`.execute(trx);
  const back = rows[0]?.from_status === 'SETTLED' ? 'SETTLED' : 'CAPTURED';
  await moveIntent(trx, ctx, intent, 'refundRejected', back);
}
