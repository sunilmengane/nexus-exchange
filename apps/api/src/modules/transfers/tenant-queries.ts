// story: T3-01, T3-02 · screen: T02 · 11 §1, §3.3, §5 (TenantTransferView) · 07 §1.1 · rules 4, 11,
// 12, 13 · The tenant's transfers for staff, inside the caller's withTenant() transaction. States
// leave only as staff views (OQ-61: a freeze reads as a hold, a rejection as a cancellation). No
// status reason, screening result or raw state is read out: the wire shape has no field for one, and
// there are no compliance cases yet, so caseRef is always null.
import {
  AppError,
  TRANSFER_STATUSES,
  customerStatusView,
  staffComplianceStatus,
  staffTransferEvent,
  staffTransferView,
  toDecimalString,
  type CurrencyCode,
  type PayoutAttemptStatus,
  type StaffComplianceStatus,
  type StaffTransferGroup,
  type StaffTransferView,
  type TransferStatus,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import type { TenantKeys } from '../../security';
import { customerSummaries, type CustomerSummary } from '../customers';
import { rebookPossible } from '../fx';
import { openRefund, paymentCard } from '../payments';
import { transferAttempts, type AttemptRecord } from '../payouts';
import { approvalOpen } from '../platform-settings';
import { quoteRevenue } from '../pricing';
// 07 §1.2: not before two hours of not knowing (the same figure the request itself checks).
import { NOT_FOUND_AFTER_MS } from './payout-failure';
import { holdDecidable } from './corrected-recipient';
import { pinnedRecipients, recipientNameChecked, type PinnedRecipient } from '../recipients';

export const TENANT_TRANSFER_FILTERS = [
  'ALL',
  'IN_PROGRESS',
  'ON_HOLD',
  'NEEDS_ACTION',
  'DELIVERED',
  'REFUNDED',
  'CLOSED',
] as const satisfies readonly ('ALL' | StaffTransferGroup)[];
export type TenantTransferFilter = (typeof TENANT_TRANSFER_FILTERS)[number];

export interface TenantTransferQuery {
  readonly limit: number;
  readonly cursor: string | null;
  readonly filter: TenantTransferFilter;
  /** Reference, customer name, recipient name or amount sent. */
  readonly q: string;
  readonly customerId: string | null;
  /** Most rows a search reads (names are encrypted, so it compares in memory). */
  readonly scanLimit?: number;
}

/** A search looks at the newest transfers only (T3-01 review). */
export const SEARCH_SCAN_LIMIT = 2000;

/** What a row shows when its recipient cannot be read: no name, no account, never a guess. */
const UNREADABLE: PinnedRecipient = { name: '', country: 'ZZ', bankName: '', accountLast4: null };

interface MoneyJson {
  readonly amountMinor: string;
  readonly currency: string;
}

export interface TenantTransfer {
  readonly id: string;
  readonly ref: string;
  readonly customer: CustomerSummary;
  readonly recipient: { name: string; country: string; bankName: string };
  readonly send: MoneyJson;
  readonly receive: MoneyJson;
  readonly payInMethod: 'OPEN_BANKING' | 'CARD' | 'WALLET';
  readonly staffStatus: StaffTransferView;
  readonly createdAt: string;
}

export interface TimelineStep {
  readonly event: string;
  readonly state: 'DONE' | 'CURRENT' | 'FAILED';
  readonly at: string;
  readonly actor: { type: 'CUSTOMER' | 'STAFF' | 'SYSTEM' | 'PARTNER'; name: string | null };
}

/** What staff can do now (rule 14): the API renders its buttons from this list. */
export type TenantAction =
  | 'RELEASE'
  /** Hand the transfer's review on to the MLRO (P8-03). */
  | 'ESCALATE'
  | 'REFUND'
  /** The payout can be tried again (liquidity came back, or it was held back). */
  | 'RETRY_PAYOUT'
  /** The currency can be bought again, once, after the provider refused (OQ-77a). */
  | 'REBOOK_FX'
  /** The partner says it has no such payout; a second person may let a new attempt go. */
  | 'PAYOUT_NOT_FOUND';

export interface TenantTransferDetail extends TenantTransfer {
  readonly recipient: TenantTransfer['recipient'] & {
    accountMasked: string;
    nameCheck: 'MATCHED' | 'NOT_CHECKED';
  };
  readonly quote: {
    fee: MoneyJson;
    total: MoneyJson;
    customerRate: string;
    tenantMarginBps: number;
    /** The tenant's share only: its FX margin and fee add-on (10 §3 P-06). */
    tenantRevenue: MoneyJson;
  };
  readonly payment: { instrument: string | null };
  readonly timeline: TimelineStep[];
  readonly payoutAttempts: {
    attempt: number;
    partner: string;
    partnerRef: string;
    result: 'SUBMITTED' | 'ACCEPTED' | 'REJECTED';
    partnerMessage: string | null;
    at: string;
  }[];
  readonly compliance: { status: StaffComplianceStatus; caseRef: string | null };
  /** Staff actions the API would accept now for this caller (rule 14). */
  actions: TenantAction[];
  /** The refund of this transfer, if one was started (staff see its status, never a reason). */
  readonly refund: { status: string; attempt: number } | null;
}

interface Row {
  id: string;
  ref: string;
  status: TransferStatus;
  customer_id: string;
  recipient_version_id: string;
  quote_id: string;
  payment_intent_id: string | null;
  pay_in_method: TenantTransfer['payInMethod'];
  send_minor: string;
  send_currency: CurrencyCode;
  fee_minor: string;
  total_minor: string;
  receive_minor: string;
  receive_currency: CurrencyCode;
  customer_rate: string;
  created_at: Date;
}

const columns = sql`id, ref, status, customer_id, recipient_version_id, quote_id, payment_intent_id,
  pay_in_method, send_minor::text as send_minor, send_currency, fee_minor::text as fee_minor,
  total_minor::text as total_minor, receive_minor::text as receive_minor, receive_currency,
  customer_rate::text as customer_rate, created_at`;

/** The pinned recipients of these rows in one query; unreadable ones are logged by transfer id. */
async function recipientsOf(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  tenantId: string,
  rows: readonly Row[],
): Promise<(row: Row) => PinnedRecipient> {
  const found = await pinnedRecipients(trx, keys, tenantId, [
    ...new Set(rows.map((r) => r.recipient_version_id)),
  ]);
  return (row) => {
    const recipient = found.get(row.recipient_version_id);
    if (recipient) return recipient;
    console.error(`tenant transfers: recipient of transfer ${row.id} cannot be read`);
    return UNREADABLE;
  };
}

function item(t: Row, customer: CustomerSummary, recipient: PinnedRecipient): TenantTransfer {
  return {
    id: t.id,
    ref: t.ref,
    customer,
    recipient: {
      name: recipient.name,
      country: recipient.country,
      bankName: recipient.bankName ?? '',
    },
    send: { amountMinor: t.send_minor, currency: t.send_currency },
    receive: { amountMinor: t.receive_minor, currency: t.receive_currency },
    payInMethod: t.pay_in_method,
    staffStatus: staffTransferView(t.status),
    createdAt: t.created_at.toISOString(),
  };
}

function matches(t: Row, names: readonly string[], q: string): boolean {
  if ([t.ref, ...names].some((v) => v.toLowerCase().includes(q))) return true;
  // "1,300", "£300" and "300.5" all find amounts that start that way.
  const amount = q.replaceAll(',', '').replace(/^[£$€₦]/, '');
  if (!/^\d+(\.\d*)?$/.test(amount)) return false;
  return toDecimalString({ minor: BigInt(t.send_minor), currency: t.send_currency }).startsWith(
    amount,
  );
}

/** GET /v1/tenant/transfers: newest first; the cursor is the last id of the previous page. */
export async function listTenantTransfers(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  ctx: TenantContext,
  { limit, cursor, filter, q, customerId, scanLimit }: TenantTransferQuery,
): Promise<{ data: TenantTransfer[]; nextCursor: string | null }> {
  const statuses =
    filter === 'ALL'
      ? TRANSFER_STATUSES
      : TRANSFER_STATUSES.filter((s) => staffTransferView(s).group === filter);
  const search = q.trim().toLowerCase();
  const own = sql`tenant_id = ${ctx.tenantId}::uuid`;
  const after = cursor
    ? sql`and (created_at, id) <
        (select created_at, id from transfer.transfer where id = ${cursor}::uuid and ${own})`
    : sql``;
  const ofCustomer = customerId ? sql`and customer_id = ${customerId}::uuid` : sql``;
  // Names are encrypted, so a search compares the newest rows here (at most the scan limit).
  const page = sql`limit ${search ? (scanLimit ?? SEARCH_SCAN_LIMIT) : limit + 1}`;
  const { rows } = await sql<Row>`
    select ${columns} from transfer.transfer
    where ${own} and status = any(${statuses as TransferStatus[]}) ${ofCustomer} ${after}
    order by created_at desc, id desc ${page}`.execute(trx);

  const customers = await customerSummaries(trx, keys, ctx.tenantId, [
    ...new Set(rows.map((r) => r.customer_id)),
  ]);
  const recipientOf = await recipientsOf(trx, keys, ctx.tenantId, rows);
  const found: TenantTransfer[] = [];
  for (const t of rows) {
    const customer = customers.get(t.customer_id);
    if (!customer) throw new AppError('INTERNAL_ERROR');
    const recipient = recipientOf(t);
    if (search && !matches(t, [customer.name, recipient.name], search)) continue;
    found.push(item(t, customer, recipient));
    if (found.length > limit) break; // one more than asked for: there is a next page
  }
  const data = found.slice(0, limit);
  return { data, nextCursor: found.length > limit ? (data.at(-1)?.id ?? null) : null };
}

interface HistoryRow {
  to_status: TransferStatus;
  actor_type: string | null;
  at: Date;
}

const FAILED: ReadonlySet<TransferStatus> = new Set(['PAYOUT_FAILED', 'RETURNED']);
const BY_PARTNER: ReadonlySet<TransferStatus> = new Set(['COMPLETED', ...FAILED]);

function actorOf(
  h: HistoryRow,
  customerName: string,
  partner: string | null,
): TimelineStep['actor'] {
  // Who rejected is never told: a rejection reads like any cancellation (OQ-61).
  if (h.to_status === 'REJECTED') return { type: 'SYSTEM', name: null };
  if (BY_PARTNER.has(h.to_status)) return { type: 'PARTNER', name: partner };
  if (h.actor_type === 'CUSTOMER') return { type: 'CUSTOMER', name: customerName };
  // Staff accounts have no display name yet.
  if (h.actor_type?.endsWith('_STAFF')) return { type: 'STAFF', name: null };
  return { type: 'SYSTEM', name: null };
}

/** Repeats of one staff label show once (a freeze after a hold adds no step: rule 12). */
function timelineOf(
  history: readonly HistoryRow[],
  customerName: string,
  partner: string | null,
): TimelineStep[] {
  const steps = history.filter((h, i) => {
    const before = history[i - 1];
    return !before || staffTransferEvent(h.to_status) !== staffTransferEvent(before.to_status);
  });
  return steps.map((h, i) => ({
    event: staffTransferEvent(h.to_status),
    state: FAILED.has(h.to_status)
      ? 'FAILED'
      : i === steps.length - 1 && !customerStatusView(h.to_status).terminal
        ? 'CURRENT'
        : 'DONE',
    at: h.at.toISOString(),
    actor: actorOf(h, customerName, partner),
  }));
}

const RESULT: Readonly<Record<PayoutAttemptStatus, 'SUBMITTED' | 'ACCEPTED' | 'REJECTED'>> = {
  CREATED: 'SUBMITTED',
  SUBMITTING: 'SUBMITTED',
  SUBMITTED: 'SUBMITTED',
  PENDING_CONFIRMATION: 'SUBMITTED',
  SUCCEEDED: 'ACCEPTED',
  RETURNED: 'ACCEPTED',
  FAILED: 'REJECTED',
};

const attemptView = (a: AttemptRecord) => ({
  attempt: a.attempt,
  partner: a.partner,
  partnerRef: a.reference,
  result: RESULT[a.status],
  partnerMessage: a.partnerMessage,
  at: a.at.toISOString(),
});

const titleCase = (brand: string) =>
  brand
    .split('_')
    .map((w) => w.charAt(0) + w.slice(1).toLowerCase())
    .join(' ');

/**
 * Whether the REFUND action is offered (rule 14): before the currency is bought or after (staff
 * cancel, BR-RF-02), or on a transfer waiting for its refund when that refund needs a staff step (the
 * approval request is not filed yet, or the provider refused it). Never with a payout attempt, never
 * for a held or frozen transfer: those read as no action at all (BR-RF-06, rule 12).
 */
function refundOffered(
  status: TransferStatus,
  payoutAttempts: number,
  refund: { status: string; approvalRequestId: string | null } | null,
): boolean {
  if (payoutAttempts > 0) return false;
  if (status === 'READY_FOR_FX' || status === 'FX_BOOKED') return refund === null;
  if (status !== 'REFUND_PENDING') return false;
  return (
    refund === null ||
    refund.status === 'FAILED' ||
    (refund.status === 'PENDING_APPROVAL' && refund.approvalRequestId === null)
  );
}

/** Staff actions for the payout and the currency purchase (P4-04, OQ-77a), for a caller who may act. */
async function payoutActions(
  trx: Transaction<unknown>,
  tenantId: string,
  t: Row,
  attempts: readonly AttemptRecord[],
  /** A corrected recipient's screening holds the payout: a person releases it, a retry cannot. */
  held: boolean,
): Promise<TenantAction[]> {
  const last = attempts.at(-1);
  const out: TenantAction[] = [];
  if (t.status === 'AWAITING_LIQUIDITY') out.push('RETRY_PAYOUT');
  // Held back before any attempt, or the last one ended and the transfer is waiting again.
  if (
    t.status === 'FX_BOOKED' &&
    !held &&
    (!last || last.status === 'FAILED' || last.status === 'RETURNED')
  ) {
    out.push('RETRY_PAYOUT');
  }
  if (t.status === 'READY_FOR_FX' && (await rebookPossible(trx, tenantId, t.id)))
    out.push('REBOOK_FX');
  if (
    t.status === 'PAYOUT_PENDING_CONFIRMATION' &&
    last?.status === 'PENDING_CONFIRMATION' &&
    last.pendingSince &&
    Date.now() - last.pendingSince.getTime() >= NOT_FOUND_AFTER_MS &&
    // One open request per transfer (I-1): not offered again while one waits or is being applied.
    !(await approvalOpen(trx, tenantId, 'PAYOUT_NOT_FOUND', { type: 'transfer', id: t.id }))
  ) {
    out.push('PAYOUT_NOT_FOUND');
  }
  return out;
}

/** GET /v1/tenant/transfers/{id}. Null when unknown or another tenant's. */
export async function getTenantTransfer(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  ctx: TenantContext,
  id: string,
  /** The caller may release a screening hold (permission and tenant mode, decided by the route). */
  canRelease = false,
  /** The caller holds tenant.transfer.action (a refund request, decided by the route). */
  canRefund = false,
): Promise<TenantTransferDetail | null> {
  const { rows } = await sql<Row>`
    select ${columns} from transfer.transfer
    where id = ${id}::uuid and tenant_id = ${ctx.tenantId}::uuid`.execute(trx);
  const t = rows[0];
  if (!t) return null;

  const customer = (await customerSummaries(trx, keys, ctx.tenantId, [t.customer_id])).get(
    t.customer_id,
  );
  const recipient = (await recipientsOf(trx, keys, ctx.tenantId, [t]))(t);
  const revenue = await quoteRevenue(trx, ctx.tenantId, t.quote_id);
  if (!customer || !revenue) throw new AppError('INTERNAL_ERROR');
  const history = await sql<HistoryRow>`
    select to_status, actor_type, at from transfer.transfer_status_history
    where transfer_id = ${t.id} and tenant_id = ${ctx.tenantId}::uuid order by id`.execute(trx);
  const attempts = await transferAttempts(trx, ctx.tenantId, t.id);
  const card = t.payment_intent_id
    ? await paymentCard(trx, ctx.tenantId, t.payment_intent_id)
    : null;
  const refund = await openRefund(trx, ctx.tenantId, t.id);
  const nameChecked = await recipientNameChecked(trx, ctx.tenantId, t.recipient_version_id);
  const held = await holdDecidable(trx, ctx.tenantId, t.id, t.status);

  const base = item(t, customer, recipient);
  const money = (minor: string | bigint): MoneyJson => ({
    amountMinor: minor.toString(),
    currency: t.send_currency,
  });
  return {
    ...base,
    recipient: {
      ...base.recipient,
      accountMasked: `••••${recipient.accountLast4 ?? ''}`,
      nameCheck: nameChecked && recipient !== UNREADABLE ? 'MATCHED' : 'NOT_CHECKED',
    },
    quote: {
      fee: money(t.fee_minor),
      total: money(t.total_minor),
      customerRate: t.customer_rate,
      tenantMarginBps: revenue.tenantMarginBps,
      // The customer's fee less the Client's share of it, plus the tenant's FX margin.
      tenantRevenue: money(
        revenue.tenantFxRevenueMinor +
          revenue.feeMinor -
          revenue.costRecoveryMinor -
          revenue.clientFeeShareMinor,
      ),
    },
    payment: {
      instrument: card ? `${titleCase(card.brand)} ••${card.last4}` : null,
    },
    timeline: timelineOf(history.rows, customer.name, attempts.at(-1)?.partner ?? null),
    payoutAttempts: attempts.map(attemptView),
    // A corrected recipient's match waits at FX_BOOKED but reads like any hold (rule 12): In review.
    compliance: {
      status: held && t.status === 'FX_BOOKED' ? 'IN_REVIEW' : staffComplianceStatus(t.status),
      caseRef: null,
    },
    // Only a screening hold (ON_HOLD): a freeze reads as a hold to staff but is not released here.
    // The route keeps each of RELEASE and ESCALATE only while the transfer's case allows it. A
    // corrected recipient's match (FX_BOOKED, OQ-88 n) is the MLRO's alone (EC-CO-06): it is not
    // offered here, and it holds back RETRY_PAYOUT.
    actions: [
      ...(canRelease && t.status === 'ON_HOLD' ? (['RELEASE', 'ESCALATE'] as const) : []),
      ...(canRefund && refundOffered(t.status, attempts.length, refund)
        ? (['REFUND'] as const)
        : []),
      ...(canRefund ? await payoutActions(trx, ctx.tenantId, t, attempts, held) : []),
    ],
    refund: refund ? { status: refund.status, attempt: refund.attempt } : null,
  };
}
