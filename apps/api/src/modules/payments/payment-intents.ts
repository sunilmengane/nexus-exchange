// story: P6-01 · 07 §2 · 09 §7 (payment.payment_intent) · BR-PI-02, BR-PI-05 · rules 3, 4, 5, 13
// Payment intents: one pay-in attempt for a transfer (or a wallet top-up). Its id is our deterministic
// reference at the provider (rule 5). Every status change goes through the 07 §2 state machine in
// packages/core, bumps the version (optimistic locking) and writes its outbox event in the caller's
// transaction (rule 3); the database guard and history trigger back this up.
import {
  AppError,
  paymentIntentTransition,
  type Money,
  type PaymentIntentStatus,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';

export type PaymentPurpose = 'TRANSFER' | 'WALLET_TOPUP';
export type PaymentMethod = 'OPEN_BANKING' | 'CARD' | 'WALLET' | 'BANK_TRANSFER';

export interface PaymentIntent {
  readonly id: string;
  readonly customerId: string;
  readonly purpose: PaymentPurpose;
  readonly purposeId: string;
  readonly method: PaymentMethod;
  readonly provider: string;
  readonly providerPaymentId: string | null;
  readonly amount: Money;
  readonly status: PaymentIntentStatus;
  readonly redirectUrl: string | null;
  readonly version: number;
}

interface IntentRow {
  id: string;
  customer_id: string;
  purpose: PaymentPurpose;
  purpose_id: string;
  method: PaymentMethod;
  provider: string;
  provider_payment_id: string | null;
  amount_minor: string;
  currency: Money['currency'];
  status: PaymentIntentStatus;
  redirect_url: string | null;
  version: number;
}

const COLUMNS = sql`id, customer_id, purpose, purpose_id, method, provider, provider_payment_id,
  amount_minor::text as amount_minor, currency, status, redirect_url, version`;

const toIntent = (r: IntentRow): PaymentIntent => ({
  id: r.id,
  customerId: r.customer_id,
  purpose: r.purpose,
  purposeId: r.purpose_id,
  method: r.method,
  provider: r.provider,
  providerPaymentId: r.provider_payment_id,
  amount: { minor: BigInt(r.amount_minor), currency: r.currency },
  status: r.status,
  redirectUrl: r.redirect_url,
  version: r.version,
});

/** 07 §2: a payment not yet paid, failed or given up (at most one per purpose, DB index). */
const OPEN: readonly PaymentIntentStatus[] = ['CREATED', 'REQUIRES_ACTION', 'AUTHORISED'];

/** The purpose's payment still in progress, locked for this transaction; null when none. */
export async function openPaymentIntent(
  trx: Transaction<unknown>,
  purpose: PaymentPurpose,
  purposeId: string,
): Promise<PaymentIntent | null> {
  const { rows } = await sql<IntentRow>`
    select ${COLUMNS} from payment.payment_intent
    where purpose = ${purpose} and purpose_id = ${purposeId}::uuid
      and status = any(${OPEN as PaymentIntentStatus[]})
    for update`.execute(trx);
  return rows[0] ? toIntent(rows[0]) : null;
}

/** A payment by its id (our provider reference), locked for this transaction. */
export async function paymentIntentById(
  trx: Transaction<unknown>,
  id: string,
): Promise<PaymentIntent | null> {
  const { rows } = await sql<IntentRow>`
    select ${COLUMNS} from payment.payment_intent where id = ${id}::uuid for update`.execute(trx);
  return rows[0] ? toIntent(rows[0]) : null;
}

export interface NewPaymentIntent {
  readonly customerId: string;
  readonly purpose: PaymentPurpose;
  readonly purposeId: string;
  readonly method: PaymentMethod;
  readonly provider: string;
  readonly amount: Money;
}

/** A new payment, born CREATED (07 §2). */
export async function createPaymentIntent(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  input: NewPaymentIntent,
): Promise<PaymentIntent> {
  const { rows } = await sql<IntentRow>`
    insert into payment.payment_intent (tenant_id, customer_id, purpose, purpose_id, method,
      provider, amount_minor, currency)
    values (${ctx.tenantId}, ${input.customerId}, ${input.purpose}, ${input.purposeId},
      ${input.method}, ${input.provider}, ${input.amount.minor.toString()}, ${input.amount.currency})
    returning ${COLUMNS}`.execute(trx);
  const row = rows[0];
  if (!row) throw new AppError('INTERNAL_ERROR');
  return toIntent(row);
}

export interface IntentChanges {
  readonly providerPaymentId?: string;
  readonly redirectUrl?: string;
  readonly failureCode?: string;
  readonly capturedAt?: Date;
  readonly settledAt?: Date;
  /** Already encrypted with the tenant key (09 §7 🔒). */
  readonly payerName?: string;
  readonly payerAccount?: string;
  readonly payerAccountHash?: string;
}

/** Moves a payment through the 07 §2 state machine and writes its outbox event. */
export async function movePaymentIntent(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  intent: PaymentIntent,
  event: string,
  to: PaymentIntentStatus,
  changes: IntentChanges = {},
): Promise<PaymentIntent> {
  const move = paymentIntentTransition(intent.status, event, to);
  const { rows } = await sql<IntentRow>`
    update payment.payment_intent set
      status = ${move.to},
      version = version + 1,
      provider_payment_id = coalesce(${changes.providerPaymentId ?? null}, provider_payment_id),
      redirect_url = coalesce(${changes.redirectUrl ?? null}, redirect_url),
      failure_code = coalesce(${changes.failureCode ?? null}, failure_code),
      captured_at = coalesce(${changes.capturedAt ?? null}::timestamptz, captured_at),
      settled_at = coalesce(${changes.settledAt ?? null}::timestamptz, settled_at),
      payer_name = coalesce(${changes.payerName ?? null}, payer_name),
      payer_account = coalesce(${changes.payerAccount ?? null}, payer_account),
      payer_account_hash = coalesce(${changes.payerAccountHash ?? null}, payer_account_hash)
    where id = ${intent.id}::uuid and version = ${intent.version}
    returning ${COLUMNS}`.execute(trx);
  const row = rows[0];
  if (!row) throw new AppError('CONFLICT_VERSION');
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${ctx.tenantId}, 'payment_intent', ${intent.id}, ${move.outboxEvent},
      ${JSON.stringify({
        paymentIntentId: intent.id,
        purpose: intent.purpose,
        purposeId: intent.purposeId,
        from: move.from,
        to: move.to,
      })}::jsonb)`.execute(trx);
  return toIntent(row);
}
