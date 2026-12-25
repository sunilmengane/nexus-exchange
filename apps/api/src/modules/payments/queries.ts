// story: C8-02 · Read-only facts about payment intents for other modules (rule 13: they never read
// payment.* themselves). Workers run as app_platform, which sees every tenant: always pass the
// tenant of the event.
import type { CurrencyCode, PaymentIntentStatus } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';

export interface PaymentFacts {
  readonly id: string;
  readonly customerId: string;
  readonly purpose: 'TRANSFER' | 'WALLET_TOPUP';
  readonly purposeId: string;
  readonly provider: string;
  readonly status: PaymentIntentStatus;
  readonly amount: { readonly minor: bigint; readonly currency: CurrencyCode };
  readonly capturedAt: Date | null;
}

export async function paymentFacts(
  trx: Transaction<unknown>,
  tenantId: string,
  intentId: string,
): Promise<PaymentFacts | null> {
  const { rows } = await sql<{
    customer_id: string;
    purpose: PaymentFacts['purpose'];
    purpose_id: string;
    provider: string;
    status: PaymentIntentStatus;
    amount_minor: string;
    currency: CurrencyCode;
    captured_at: Date | null;
  }>`
    select customer_id, purpose, purpose_id, provider, status, amount_minor::text as amount_minor,
           currency, captured_at
    from payment.payment_intent
    where id = ${intentId}::uuid and tenant_id = ${tenantId}::uuid`.execute(trx);
  const r = rows[0];
  if (!r) return null;
  return {
    id: intentId,
    customerId: r.customer_id,
    purpose: r.purpose,
    purposeId: r.purpose_id,
    provider: r.provider,
    status: r.status,
    amount: { minor: BigInt(r.amount_minor), currency: r.currency },
    capturedAt: r.captured_at,
  };
}

/** True while a transfer's payment has taken money or may still take it: no cancel, no second
 *  attempt, no fall back to "waiting for payment". CREATED counts: the acquirer call may be in
 *  flight or have timed out (EC-PI-08). Workers run as app_platform, which sees every tenant: the
 *  tenant is required. */
export async function hasLivePayment(
  trx: Transaction<unknown>,
  tenantId: string,
  purposeId: string,
): Promise<boolean> {
  const { rows } = await sql`
    select 1 from payment.payment_intent
    where purpose = 'TRANSFER' and purpose_id = ${purposeId}::uuid
      and tenant_id = ${tenantId}::uuid
      and status in ('CREATED', 'REQUIRES_ACTION', 'AUTHORISED', 'CAPTURED', 'SETTLED')
    limit 1`.execute(trx);
  return rows.length > 0;
}

/** P6-02, OQ-82: the acquirer captured this intent after we had cancelled or expired it. Such money
 *  never funds anything: we had already told the customer the attempt was over. */
export async function capturedAfterCancel(
  trx: Transaction<unknown>,
  tenantId: string,
  intentId: string,
): Promise<boolean> {
  const { rows } = await sql`
    select 1 from payment.payment_intent_status_history
    where payment_intent_id = ${intentId}::uuid and tenant_id = ${tenantId}::uuid
      and from_status in ('CANCELLED', 'EXPIRED') and to_status = 'CAPTURED'
    limit 1`.execute(trx);
  return rows.length > 0;
}

/** The transfer's payment that is waiting for the customer at 3-D Secure, so they can go back to
 *  the same page. Never a reason to start another attempt. */
export async function pendingChallenge(
  trx: Transaction<unknown>,
  tenantId: string,
  purposeId: string,
): Promise<{ readonly paymentIntentId: string; readonly redirectUrl: string } | null> {
  const { rows } = await sql<{ id: string; redirect_url: string }>`
    select id, redirect_url from payment.payment_intent
    where purpose = 'TRANSFER' and purpose_id = ${purposeId}::uuid
      and tenant_id = ${tenantId}::uuid and method = 'CARD'
      and status = 'REQUIRES_ACTION' and redirect_url is not null
    limit 1`.execute(trx);
  const r = rows[0];
  return r ? { paymentIntentId: r.id, redirectUrl: r.redirect_url } : null;
}

/** T3-02: the saved card behind a payment, brand and last four only (BR-PI-09). Null when the card
 *  was not saved or the payment was not by card. */
export async function paymentCard(
  trx: Transaction<unknown>,
  tenantId: string,
  intentId: string,
): Promise<{ readonly brand: string; readonly last4: string } | null> {
  const { rows } = await sql<{ brand: string; last4: string }>`
    select t.brand, t.last4 from payment.payment_intent i
    join payment.card_token t on t.id = i.card_token_id and t.tenant_id = i.tenant_id
    where i.id = ${intentId}::uuid and i.tenant_id = ${tenantId}::uuid`.execute(trx);
  return rows[0] ?? null;
}
