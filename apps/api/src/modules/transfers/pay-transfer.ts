// story: C7-08, P6-01 · screen W02 (Pay) · 11 §3.2 (POST /v1/customer/transfers/{id}/payment) ·
// 07 §1.2 (payInInitiated), §2 · BR-QT-06, BR-PI-02, BR-PI-05 · rules 3, 4, 5, 9, 11, 13
// The customer pays a transfer by bank (Open Banking):
//   1. one transaction: the transfer must be waiting for payment by bank, its quote lock still
//      running (BR-QT-06, otherwise refresh); the open payment intent is reused or a new one created;
//   2. the provider is called outside any transaction, with the intent id as our reference, so a
//      retry after a crash or timeout reuses the same payment at the provider (rules 5, 6);
//   3. one transaction: the intent waits for the customer at their bank (REQUIRES_ACTION), the
//      transfer moves to PAYMENT_PROCESSING (payInInitiated), both with outbox events, plus audit.
// The bank's answer arrives by webhook (BR-PI-05); the redirect back only refreshes the screen.
// Card payments (C8-02) join this endpoint as another method.
import { AppError, transferTransition, type TransferStatus } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import type { OpenBankingPort } from '../integrations';
import {
  createPaymentIntent,
  movePaymentIntent,
  openPaymentIntent,
  type PaymentIntent,
} from '../payments';
import { lockedQuoteExpiry } from '../pricing';
import type { TenantKeys } from '../../security';

export interface PayTransferDeps {
  readonly openBanking: OpenBankingPort;
  /** Where the bank sends the customer back: the customer website's transfer page. */
  readonly returnUrl: (transferId: string) => string;
  readonly now?: () => Date;
}

export interface PayByBank {
  readonly method: 'OPEN_BANKING';
  readonly bankId: string;
}

export interface PaymentStartedView {
  readonly paymentIntentId: string;
  readonly method: 'OPEN_BANKING';
  /** The customer must approve at their bank (07 §2); the same shape as card's REQUIRES_ACTION. */
  readonly status: 'REQUIRES_ACTION';
  /** Send the customer here to approve the payment in their bank. */
  readonly redirectUrl: string;
}

type Run = <T>(fn: (trx: Transaction<unknown>, keys: TenantKeys) => Promise<T>) => Promise<T>;

interface PayRow {
  id: string;
  ref: string;
  customer_id: string;
  status: TransferStatus;
  version: number;
  pay_in_method: string;
  quote_id: string;
  total_minor: string;
  send_currency: 'GBP' | 'EUR' | 'USD' | 'NGN';
}

async function transferForPayment(trx: Transaction<unknown>, id: string) {
  const { rows } = await sql<PayRow>`
    select id, ref, customer_id, status, version, pay_in_method, quote_id,
           total_minor::text as total_minor, send_currency
    from transfer.transfer where id = ${id}::uuid for update`.execute(trx);
  return rows[0] ?? null;
}

/** POST /v1/customer/transfers/{id}/payment. `run` opens the customer's withTenant() transaction. */
export async function startTransferPayment(
  deps: PayTransferDeps,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  transferId: string,
  input: PayByBank,
  run: Run,
): Promise<PaymentStartedView> {
  if (!ctx.customerId) throw new AppError('FORBIDDEN');
  const now = deps.now?.() ?? new Date();

  // 1. Check the transfer and get its payment intent.
  const prepared = await run(async (trx) => {
    const t = await transferForPayment(trx, transferId);
    if (!t) throw new AppError('NOT_FOUND');
    const open = await openPaymentIntent(trx, 'TRANSFER', t.id);
    // Already sent to the bank (a second tap, or the redirect lost): the same page again.
    if (
      t.status === 'PAYMENT_PROCESSING' &&
      open?.status === 'REQUIRES_ACTION' &&
      open.redirectUrl
    ) {
      return { transfer: t, intent: open, done: open.redirectUrl };
    }
    if (t.status !== 'AWAITING_PAYMENT') {
      throw new AppError('INVALID_STATE_TRANSITION', { detail: `cannot pay from ${t.status}` });
    }
    if (t.pay_in_method !== input.method) throw new AppError('PAYMENT_METHOD_UNAVAILABLE');
    // BR-QT-06: the lock ran out before paying started; the customer refreshes the quote.
    const expiry = await lockedQuoteExpiry(trx, t.quote_id);
    if (!expiry || expiry.getTime() <= now.getTime()) throw new AppError('QUOTE_EXPIRED');
    const intent =
      open ??
      (await createPaymentIntent(trx, ctx, {
        customerId: t.customer_id,
        purpose: 'TRANSFER',
        purposeId: t.id,
        method: 'OPEN_BANKING',
        provider: deps.openBanking.provider,
        amount: { minor: BigInt(t.total_minor), currency: t.send_currency },
      }));
    return { transfer: t, intent, done: null as string | null };
  });
  if (prepared.done) {
    return {
      paymentIntentId: prepared.intent.id,
      method: 'OPEN_BANKING',
      status: 'REQUIRES_ACTION',
      redirectUrl: prepared.done,
    };
  }

  // 2. The provider, outside any transaction (rule 6), with our deterministic reference (rule 5).
  const started = await deps.openBanking.createPayment({
    reference: prepared.intent.id,
    amount: prepared.intent.amount,
    bankId: input.bankId,
    returnUrl: deps.returnUrl(prepared.transfer.id),
    statementReference: prepared.transfer.ref,
  });

  // 3. Record it: the intent waits for the bank, the transfer is processing.
  return run(async (trx) => {
    const t = await transferForPayment(trx, transferId);
    const intent = await openPaymentIntent(trx, 'TRANSFER', transferId);
    if (!t || !intent || intent.id !== prepared.intent.id) throw new AppError('CONFLICT_VERSION');
    let waiting: PaymentIntent = intent;
    if (intent.status === 'CREATED') {
      waiting = await movePaymentIntent(trx, ctx, intent, 'actionRequired', 'REQUIRES_ACTION', {
        providerPaymentId: started.providerPaymentId,
        redirectUrl: started.authUrl,
      });
    }
    if (t.status === 'AWAITING_PAYMENT') {
      const move = transferTransition(t.status, 'payInInitiated', 'PAYMENT_PROCESSING');
      const updated = await sql<{ version: number }>`
        update transfer.transfer set status = ${move.to}, last_event = ${move.event},
          version = version + 1, payment_intent_id = ${waiting.id}::uuid
        where id = ${t.id}::uuid and version = ${t.version} returning version`.execute(trx);
      if (!updated.rows[0]) throw new AppError('CONFLICT_VERSION');
      await sql`
        insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
        values (${ctx.tenantId}, 'transfer', ${t.id}, ${move.outboxEvent},
          ${JSON.stringify({ transferId: t.id, ref: t.ref, from: t.status, to: move.to, paymentIntentId: waiting.id })}::jsonb)`.execute(
        trx,
      );
      await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
        action: 'transfer.pay',
        targetType: 'transfer',
        targetId: t.id,
        before: { status: t.status },
        after: { status: move.to, paymentIntentId: waiting.id, method: 'OPEN_BANKING' },
      });
    }
    return {
      paymentIntentId: waiting.id,
      method: 'OPEN_BANKING' as const,
      status: 'REQUIRES_ACTION' as const,
      redirectUrl: waiting.redirectUrl ?? started.authUrl,
    };
  });
}
