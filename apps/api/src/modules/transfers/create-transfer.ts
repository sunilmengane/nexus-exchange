// story: C7-07, P4-01, P4-05 · screen W02 · 11 §3.2 (POST /v1/customer/transfers, /cancel), §5 ·
// 07 §1 · BR-TR-01, BR-TR-02, BR-QT-02, BR-QT-05, BR-RC-05 · 06 §6.1 · rules 3, 4, 5, 8, 11, 12, 13
// The customer confirms the review screen:
//   1. their indicative quote is read and fresh rates fetched, outside any transaction (pricing);
//   2. one transaction: the BR-TR-01 checks (active customer, tier and 30-day limit, recipient that
//      can be paid, pay-in method on), the quote locked as a new snapshot (BR-QT-02), the transfer
//      created AWAITING_PAYMENT through the state machine with its NX reference, the recipient
//      version pinned (BR-RC-05), an outbox event and an audit event.
// Paying (pay-in) is the next step; the payment timeout is set from the create event (P4-03).
import {
  AppError,
  customerStatusView,
  transferReference,
  transferTransition,
  type CustomerStatusView,
  type Money,
  type TransferStatus,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { randomBytes } from 'node:crypto';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import { sendingProfile } from '../customers';
import type { FxRatePort } from '../integrations';
import { hasLivePayment } from '../payments';
import type { SettingsService } from '../platform-settings';
import { prepareQuoteLock, type QuoteView } from '../pricing';
import { pinnedRecipient, recipientForTransfer } from '../recipients';
import type { TenantKeys } from '../../security';

export const PURPOSES = [
  'FAMILY_SUPPORT',
  'EDUCATION',
  'MEDICAL',
  'PROPERTY',
  'BUSINESS_INVOICE',
  'SAVINGS',
  'GIFT',
  'OTHER',
] as const;
export const PAY_IN_METHODS = ['OPEN_BANKING', 'CARD', 'WALLET'] as const;
export type PayInMethod = (typeof PAY_IN_METHODS)[number];

const PAY_IN_SETTING = {
  OPEN_BANKING: 'payin.ob',
  CARD: 'payin.card',
  WALLET: 'payin.walletpay',
} as const;

export type CustomerAction = 'PAY' | 'CANCEL' | 'ACCEPT_REQUOTE' | 'REFUND' | 'CORRECT_RECIPIENT';

/** The 07 §1.2 moves a customer may start from each state (11 §5 Transfer.actions). */
const CUSTOMER_ACTIONS: Partial<Record<TransferStatus, readonly CustomerAction[]>> = {
  AWAITING_PAYMENT: ['PAY', 'CANCEL'],
  REQUOTE_REQUIRED: ['ACCEPT_REQUOTE', 'REFUND'],
  PAYOUT_FAILED: ['CORRECT_RECIPIENT', 'REFUND'],
  RETURNED: ['CORRECT_RECIPIENT', 'REFUND'],
};

/** Transfers in these states no longer count towards the 30-day allowance. */
const NOT_COUNTED: readonly TransferStatus[] = ['CANCELLED', 'EXPIRED', 'REFUNDED'];

export interface NewTransfer {
  readonly indicativeQuoteId: string;
  readonly recipientId: string;
  readonly purpose: (typeof PURPOSES)[number];
  readonly purposeDetail?: string | undefined;
  readonly reference?: string | undefined;
  readonly payInMethod: PayInMethod;
  readonly channel: 'WEB' | 'IOS' | 'ANDROID' | 'API';
}

interface MoneyJson {
  readonly amountMinor: string;
  readonly currency: string;
}

/** 11 §5 Transfer, as the customer sees it (rule 12: customer status only). */
export interface CustomerTransferView {
  readonly id: string;
  readonly ref: string;
  readonly customerStatus: CustomerStatusView;
  readonly recipient: {
    readonly name: string;
    readonly country: string;
    readonly bankName: string | null;
    readonly accountLast4: string | null;
  };
  readonly send: MoneyJson;
  readonly receive: MoneyJson;
  readonly createdAt: string;
  readonly actions: CustomerAction[];
}

export interface CreatedTransferView extends CustomerTransferView {
  readonly quote: QuoteView;
  readonly lockExpiresAt: string;
}

export interface TransferDeps {
  readonly rates: FxRatePort;
  readonly settings: Pick<SettingsService, 'get'>;
  readonly now?: () => Date;
}

type Run = <T>(fn: (trx: Transaction<unknown>, keys: TenantKeys) => Promise<T>) => Promise<T>;

const json = (m: Money): MoneyJson => ({ amountMinor: m.minor.toString(), currency: m.currency });

/** 06 §6.1: the tier's rolling 30-day send limit; null when set per approval (T3). */
async function monthlyLimit(
  settings: TransferDeps['settings'],
  profile: { type: string; kycTier: string | null },
): Promise<Money | null> {
  if (profile.type === 'BUSINESS') return settings.get('limits.biz_monthly');
  switch (profile.kycTier) {
    case 'T1':
      return settings.get('kyc.tier1');
    case 'T2':
      return settings.get('kyc.tier2');
    case 'T3':
      return null;
    default:
      throw new AppError('KYC_TIER_INSUFFICIENT'); // T0 cannot send
  }
}

async function usedLast30Days(trx: Transaction<unknown>, currency: string, now: Date) {
  const { rows } = await sql<{ used: string }>`
    select coalesce(sum(send_minor), 0)::text as used from transfer.transfer
    where send_currency = ${currency} and created_at > ${now}::timestamptz - interval '30 days'
      and status <> all(${NOT_COUNTED as TransferStatus[]})`.execute(trx);
  return BigInt(rows[0]?.used ?? '0');
}

export interface SendingAllowance {
  readonly tier: string | null;
  /** null when the limit is set per approval (tier 3). */
  readonly limit: MoneyJson | null;
  readonly used: MoneyJson;
  readonly remaining: MoneyJson | null;
}

/** 11 §3.2 GET /v1/me/limits: the same rolling 30-day figures that create() enforces (06 §6.1). */
export async function sendingAllowance(
  deps: Pick<TransferDeps, 'settings' | 'now'>,
  ctx: TenantContext,
  run: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>,
): Promise<SendingAllowance> {
  if (!ctx.customerId) throw new AppError('FORBIDDEN');
  return run(async (trx) => {
    const profile = await sendingProfile(trx, ctx.customerId ?? '');
    if (!profile) throw new AppError('FORBIDDEN');
    const cannotSend =
      profile.type !== 'BUSINESS' && !['T1', 'T2', 'T3'].includes(profile.kycTier ?? '');
    // Tier 0 cannot send (create() refuses it), so its allowance reads zero.
    const limit: Money | null = cannotSend
      ? { minor: 0n, currency: 'GBP' }
      : await monthlyLimit(deps.settings, profile);
    const currency = limit?.currency ?? 'GBP';
    const used = await usedLast30Days(trx, currency, deps.now?.() ?? new Date());
    return {
      tier: profile.kycTier,
      limit: limit ? json(limit) : null,
      used: json({ minor: used, currency }),
      remaining: limit
        ? json({ minor: limit.minor > used ? limit.minor - used : 0n, currency })
        : null,
    };
  });
}

async function writeOutbox(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  id: string,
  event: string,
  payload: Record<string, unknown>,
) {
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${ctx.tenantId}, 'transfer', ${id}, ${event}, ${JSON.stringify(payload)}::jsonb)`.execute(
    trx,
  );
}

/** POST /v1/customer/transfers. `run` opens the customer's withTenant() transaction. */
export async function createTransfer(
  deps: TransferDeps,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  input: NewTransfer,
  run: Run,
): Promise<CreatedTransferView> {
  if (!ctx.customerId || !ctx.actorId) throw new AppError('FORBIDDEN');
  // BR-TR-02: "other" always says what for.
  if (input.purpose === 'OTHER' && !input.purposeDetail?.trim()) {
    throw new AppError('VALIDATION_FAILED', {
      fields: [{ path: 'purposeDetail', code: 'REQUIRED' }],
    });
  }
  if (!(await deps.settings.get(PAY_IN_SETTING[input.payInMethod]))) {
    throw new AppError('PAYMENT_METHOD_UNAVAILABLE');
  }
  const now = deps.now?.() ?? new Date();
  // 07 §1.3, BR-TR-10: no payment within this time -> EXPIRED (the timer is set from the create event).
  const paymentTimeoutHours = await deps.settings.get('transfer.payment_timeout_hours');
  const lock = await prepareQuoteLock(
    { rates: deps.rates, settings: deps.settings, now: () => now },
    ctx,
    input.indicativeQuoteId,
    (fn) => run((trx) => fn(trx)),
  );

  return run(async (trx, keys) => {
    // BR-TR-01 prerequisites.
    const profile = await sendingProfile(trx, ctx.customerId ?? '');
    if (!profile) throw new AppError('FORBIDDEN');
    if (profile.status === 'FROZEN') throw new AppError('CUSTOMER_FROZEN');
    if (profile.status !== 'ACTIVE') throw new AppError('CUSTOMER_NOT_ACTIVE');
    const limit = await monthlyLimit(deps.settings, profile);
    const recipient = await recipientForTransfer(trx, keys, input.recipientId);
    if (!recipient) throw new AppError('NOT_FOUND');
    if (!recipient.customerStatus.canSend) throw new AppError('RECIPIENT_NOT_VERIFIED');

    const { view: quote, snapshot } = await lock(trx, input.payInMethod);
    if (recipient.currency !== snapshot.receive.currency) throw new AppError('VALIDATION_FAILED');
    if (limit && limit.currency === snapshot.send.currency) {
      const used = await usedLast30Days(trx, snapshot.send.currency, now);
      if (used + snapshot.send.minor > limit.minor) {
        const remaining = limit.minor > used ? limit.minor - used : 0n;
        throw new AppError('LIMIT_EXCEEDED', {
          extra: { limitWindow: 'ROLLING_30_DAYS', remainingMinor: remaining.toString() },
        });
      }
    }

    const move = transferTransition(null, 'create', 'AWAITING_PAYMENT');
    const ref = transferReference(now, () => randomBytes(4));
    const { rows } = await sql<{ id: string }>`
      insert into transfer.transfer (tenant_id, customer_id, ref, corridor_id, status, last_event,
        quote_id, purpose, purpose_detail, reference_for_recipient, send_minor, send_currency,
        fee_minor, total_minor, receive_minor, receive_currency, customer_rate, recipient_id,
        recipient_version_id, pay_in_method, created_by_user_id, expires_at, channel, created_at)
      values (${ctx.tenantId}, ${ctx.customerId}, ${ref}, ${snapshot.corridorId}, ${move.to},
        ${move.event}, ${snapshot.id}, ${input.purpose}, ${input.purposeDetail?.trim() || null},
        ${input.reference?.trim() || null}, ${snapshot.send.minor.toString()},
        ${snapshot.send.currency}, ${snapshot.fee.minor.toString()},
        ${snapshot.total.minor.toString()}, ${snapshot.receive.minor.toString()},
        ${snapshot.receive.currency}, ${snapshot.customerRate}, ${recipient.id},
        ${recipient.versionId}, ${input.payInMethod}, ${ctx.actorId},
        ${new Date(now.getTime() + paymentTimeoutHours * 3_600_000)}, ${input.channel}, ${now})
      returning id`.execute(trx);
    const id = rows[0]?.id;
    if (!id) throw new AppError('INTERNAL_ERROR');
    await writeOutbox(trx, ctx, id, move.outboxEvent, {
      transferId: id,
      ref,
      from: null,
      to: move.to,
      quoteId: snapshot.id,
    });
    await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
      action: 'transfer.create',
      targetType: 'transfer',
      targetId: id,
      after: {
        ref,
        status: move.to,
        quoteId: snapshot.id,
        sendMinor: snapshot.send.minor.toString(),
        currency: snapshot.send.currency,
        payInMethod: input.payInMethod,
        recipientVersionId: recipient.versionId,
      },
    });

    return {
      id,
      ref,
      customerStatus: customerStatusView(move.to),
      recipient: {
        name: recipient.name,
        country: recipient.country,
        bankName: recipient.bankName,
        accountLast4: recipient.accountLast4,
      },
      send: json(snapshot.send),
      receive: json(snapshot.receive),
      createdAt: now.toISOString(),
      actions: [...(CUSTOMER_ACTIONS[move.to] ?? [])],
      quote,
      lockExpiresAt: snapshot.expiresAt.toISOString(),
    };
  });
}

interface TransferRow {
  id: string;
  ref: string;
  status: TransferStatus;
  version: number;
  send_minor: string;
  send_currency: Money['currency'];
  receive_minor: string;
  receive_currency: Money['currency'];
  recipient_version_id: string;
  created_at: Date;
}

/**
 * POST /v1/customer/transfers/{id}/cancel: before any payment starts (07 §1.2 cancel from
 * AWAITING_PAYMENT). A payment in progress is cancelled only once the provider confirms it was
 * not executed, which comes with pay-in.
 */
export async function cancelTransfer(
  ctx: TenantContext,
  meta: AuditRequestMeta,
  id: string,
  run: Run,
): Promise<CustomerTransferView> {
  return run(async (trx, keys) => {
    const { rows } = await sql<TransferRow>`
      select id, ref, status, version, send_minor, send_currency, receive_minor, receive_currency,
             recipient_version_id, created_at
      from transfer.transfer where id = ${id}::uuid for update`.execute(trx);
    const t = rows[0];
    if (!t) throw new AppError('NOT_FOUND');
    if (t.status !== 'AWAITING_PAYMENT') {
      // Fixed text: naming the state would tell the customer about a hold (rule 12).
      throw new AppError('INVALID_STATE_TRANSITION', {
        detail: 'this transfer cannot be cancelled now',
      });
    }
    // Money taken or on its way: the payment consumer moves the transfer on, never cancel it.
    if (await hasLivePayment(trx, ctx.tenantId, t.id)) {
      throw new AppError('INVALID_STATE_TRANSITION', { detail: 'a payment is in progress' });
    }
    const move = transferTransition(t.status, 'cancel', 'CANCELLED');
    const updated = await sql<{ version: number }>`
      update transfer.transfer set status = ${move.to}, last_event = ${move.event},
        version = version + 1, status_reason = 'Cancelled by the customer'
      where id = ${t.id} and version = ${t.version} returning version`.execute(trx);
    if (!updated.rows[0]) throw new AppError('CONFLICT_VERSION');
    await writeOutbox(trx, ctx, t.id, move.outboxEvent, {
      transferId: t.id,
      ref: t.ref,
      from: t.status,
      to: move.to,
    });
    await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
      action: 'transfer.cancel',
      targetType: 'transfer',
      targetId: t.id,
      before: { status: t.status },
      after: { status: move.to },
    });
    const recipient = await pinnedRecipient(trx, keys, t.recipient_version_id);
    return {
      id: t.id,
      ref: t.ref,
      customerStatus: customerStatusView(move.to),
      recipient: recipient ?? { name: '', country: '', bankName: null, accountLast4: null },
      send: { amountMinor: t.send_minor, currency: t.send_currency },
      receive: { amountMinor: t.receive_minor, currency: t.receive_currency },
      createdAt: t.created_at.toISOString(),
      actions: [...(CUSTOMER_ACTIONS[move.to] ?? [])],
    };
  });
}
