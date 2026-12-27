// story: C11-01 · screens W04, M15 · 11 §1 (cursor pagination, filters), §3.2 (GET
// /v1/customer/transfers, /{id}), §5 · 07 §1.1 · BR-RC-05 · rules 4, 11, 12, 13
// The signed-in customer's transfers, read inside their withTenant() transaction. Only the customer
// view leaves here (rule 12): no raw state, history event, reason or actor. The timeline is labels
// and times, and it forgets reviews that are over, so a released or rejected hold cannot be told
// apart from automated checks.
import {
  AppError,
  TRANSFER_STATUSES,
  customerActionsFor,
  customerStatusView,
  isOnItsWay,
  rateDisplay,
  toDecimalString,
  type CustomerStatusLabel,
  type CustomerStatusView,
  type Money,
  type TransferStatus,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { sendingProfile } from '../customers';
import { hasLivePayment, pendingChallenge } from '../payments';
import { replacedWatchRunning } from '../payouts';
import type { SettingsService } from '../platform-settings';
import { quoteLockExpiresAt, quoteTerms } from '../pricing';
import { pinnedRecipient, type PinnedRecipient } from '../recipients';
import type { TenantKeys } from '../../security';
import type { CustomerTransferView } from './create-transfer';

export const TRANSFER_FILTERS = ['ALL', 'IN_PROGRESS', 'NEEDS_YOU', 'DONE'] as const;
export type TransferFilter = (typeof TRANSFER_FILTERS)[number];

export interface TransferReadDeps {
  readonly settings: Pick<SettingsService, 'get'>;
  /** Whether a card acquirer is connected; without one nothing can be paid by card. */
  readonly cardAvailable: boolean;
  readonly now?: () => Date;
}

export interface TransferListQuery {
  readonly limit: number;
  readonly cursor: string | null;
  readonly filter: TransferFilter;
  /** Recipient name, transfer reference or amount sent. */
  readonly q: string;
  readonly createdFrom: Date | null;
  /** C12-01: the monthly statement's end (exclusive); omitted = no end. */
  readonly createdBefore?: Date | null;
}

export interface TimelineEntry {
  readonly label: CustomerStatusLabel;
  readonly at: string;
}

type MoneyJson = { readonly amountMinor: string; readonly currency: string };

export interface CustomerTransferDetail extends CustomerTransferView {
  /** What the customer pays: amount sent plus fee (the Pay by card link shows it). */
  readonly total: MoneyJson;
  /** C11-02 tracking rows, from the quote snapshot (BR-TX-01): the fee and the rate. */
  readonly fee: MoneyJson;
  readonly rate: string;
  /**
   * When it should arrive: funds received plus the corridor's latest delivery time, while it is on
   * its way and that time is still ahead; null otherwise. The same for every state on the way
   * (rule 12: a review is not told apart).
   */
  readonly expectedBy: string | null;
  readonly timeline: TimelineEntry[];
}

/** C11-03 · M16 · BR-TX-02: the receipt of a delivered transfer. */
export interface CustomerReceipt {
  readonly id: string;
  readonly ref: string;
  readonly recipient: PinnedRecipient;
  readonly send: MoneyJson;
  readonly fee: MoneyJson;
  readonly total: MoneyJson;
  /** What the ledger holds as paid in for it (P-01, P-02, P-12 matched). */
  readonly paid: MoneyJson;
  readonly rate: string;
  readonly receive: MoneyJson;
  readonly payInMethod: string;
  readonly deliveredAt: string;
}

type Run = <T>(fn: (trx: Transaction<unknown>, keys: TenantKeys) => Promise<T>) => Promise<T>;

interface Row {
  id: string;
  ref: string;
  status: TransferStatus;
  quote_id: string;
  pay_in_method: string;
  send_minor: string;
  send_currency: Money['currency'];
  total_minor: string;
  receive_minor: string;
  receive_currency: Money['currency'];
  recipient_version_id: string;
  funds_received_at: Date | null;
  completed_at: Date | null;
  created_at: Date;
}

/** W04 chips: membership comes from the customer view of the state (11 §5), never the client. */
const IN_FILTER: Record<Exclude<TransferFilter, 'ALL'>, (v: CustomerStatusView) => boolean> = {
  NEEDS_YOU: (v) => v.needsCustomer,
  DONE: (v) => v.terminal,
  IN_PROGRESS: (v) => !v.needsCustomer && !v.terminal,
};

/** Own transfers only: RLS already says so (09 §0.3); the predicate says it again. */
const own = (ctx: TenantContext) =>
  sql`tenant_id = ${ctx.tenantId}::uuid and customer_id = ${ctx.customerId ?? null}::uuid`;

const columns = sql`id, ref, status, quote_id, pay_in_method, send_minor::text as send_minor,
  send_currency, total_minor::text as total_minor, receive_minor::text as receive_minor, receive_currency, recipient_version_id,
  funds_received_at, completed_at, created_at`;

/** The 07 §1.2 moves the server would accept now: the same checks as pay and cancel. */
async function actionsFor(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  deps: TransferReadDeps,
  t: Row,
): Promise<CustomerTransferView['actions']> {
  // C11-04 (M19, M20): REQUOTE_REQUIRED, AWAITING_TOP_UP, PAYOUT_FAILED and RETURNED offer their
  // 07 §1.1 list as it is; only waiting for payment depends on live checks.
  // No REFUND while a payout reference replaced after "not found" may still be paid (OQ-88 g, I-3).
  if (
    (t.status === 'PAYOUT_FAILED' || t.status === 'RETURNED') &&
    (await replacedWatchRunning(trx, ctx.tenantId, t.id))
  ) {
    return customerActionsFor(t.status).filter((a) => a !== 'REFUND');
  }
  if (t.status !== 'AWAITING_PAYMENT') return [...customerActionsFor(t.status)];
  const live = await hasLivePayment(trx, ctx.tenantId, t.id);
  const cancel: 'CANCEL'[] = live ? [] : ['CANCEL'];
  // A live payment can only be paid by going back to its open 3-D Secure page.
  if (live && !(await pendingChallenge(trx, ctx.tenantId, t.id))) return cancel;
  if (t.pay_in_method !== 'CARD' || !deps.cardAvailable) return cancel;
  if (!(await deps.settings.get('payin.card'))) return cancel;
  const profile = await sendingProfile(trx, ctx.customerId ?? '');
  if (profile?.status !== 'ACTIVE') return cancel;
  const lockEnds = await quoteLockExpiresAt(trx, ctx.tenantId, t.quote_id);
  if (!lockEnds || lockEnds <= (deps.now?.() ?? new Date())) return cancel;
  return ['PAY', ...cancel];
}

/** Reads each pinned recipient once per request (names are decrypted here, so q works on them). */
function recipientReader(trx: Transaction<unknown>, keys: TenantKeys) {
  const seen = new Map<string, PinnedRecipient>();
  return async (versionId: string): Promise<PinnedRecipient> => {
    const known = seen.get(versionId);
    if (known) return known;
    const found = await pinnedRecipient(trx, keys, versionId);
    if (!found) throw new AppError('INTERNAL_ERROR');
    seen.set(versionId, found);
    return found;
  };
}

function matches(t: Row, recipient: PinnedRecipient, q: string): boolean {
  if (recipient.name.toLowerCase().includes(q) || t.ref.toLowerCase().includes(q)) return true;
  // "1,300", "£300" and "300.5" all find amounts that start that way.
  const amount = q.replaceAll(',', '').replace(/^[£$€₦]/, '');
  if (!/^\d+(\.\d*)?$/.test(amount)) return false;
  return toDecimalString({ minor: BigInt(t.send_minor), currency: t.send_currency }).startsWith(
    amount,
  );
}

async function view(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  deps: TransferReadDeps,
  t: Row,
  recipient: PinnedRecipient,
): Promise<CustomerTransferView> {
  return {
    id: t.id,
    ref: t.ref,
    customerStatus: customerStatusView(t.status),
    recipient,
    send: { amountMinor: t.send_minor, currency: t.send_currency },
    receive: { amountMinor: t.receive_minor, currency: t.receive_currency },
    createdAt: t.created_at.toISOString(),
    actions: await actionsFor(trx, ctx, deps, t),
  };
}

/** GET /v1/customer/transfers: newest first; the cursor is the last id of the previous page. */
export async function listCustomerTransfers(
  deps: TransferReadDeps,
  ctx: TenantContext,
  { limit, cursor, filter, q, createdFrom, createdBefore }: TransferListQuery,
  run: Run,
): Promise<{ data: CustomerTransferView[]; nextCursor: string | null }> {
  if (!ctx.customerId) throw new AppError('FORBIDDEN');
  const search = q.trim().toLowerCase();
  return run(async (trx, keys) => {
    const statuses =
      filter === 'ALL'
        ? TRANSFER_STATUSES
        : TRANSFER_STATUSES.filter((s) => IN_FILTER[filter](customerStatusView(s)));
    const after = cursor
      ? sql`and (created_at, id) <
          (select created_at, id from transfer.transfer where id = ${cursor}::uuid and ${own(ctx)})`
      : sql``;
    const since = createdFrom ? sql`and created_at >= ${createdFrom}` : sql``;
    const until = createdBefore ? sql`and created_at < ${createdBefore}` : sql``;
    // Recipient names are encrypted, so a search reads all of the customer's rows and matches here.
    const page = search ? sql`` : sql`limit ${limit + 1}`;
    const { rows } = await sql<Row>`
      select ${columns} from transfer.transfer
      where ${own(ctx)} and status = any(${statuses as TransferStatus[]}) ${after} ${since} ${until}
      order by created_at desc, id desc ${page}`.execute(trx);

    const recipientOf = recipientReader(trx, keys);
    const found: [Row, PinnedRecipient][] = [];
    for (const t of rows) {
      const recipient = await recipientOf(t.recipient_version_id);
      if (search && !matches(t, recipient, search)) continue;
      found.push([t, recipient]);
      if (found.length > limit) break; // one more than asked for: there is a next page
    }
    const data: CustomerTransferView[] = [];
    for (const [t, recipient] of found.slice(0, limit)) {
      data.push(await view(trx, ctx, deps, t, recipient));
    }
    return { data, nextCursor: found.length > limit ? (data.at(-1)?.id ?? null) : null };
  });
}

/**
 * A compliance outcome followed by its refund (REJECTED or FROZEN, then REFUND_PENDING) reads as
 * "processing" (rule 12, final review I-1): exactly like support cancelling a transfer that was being
 * processed (READY_FOR_FX or FX_BOOKED, then REFUND_PENDING). Without it a reject showed "Cancelled"
 * before "Refund in progress", which no other path produces.
 */
function labelOf(
  history: readonly { to_status: TransferStatus }[],
  i: number,
): CustomerStatusLabel {
  const status = history[i]?.to_status as TransferStatus;
  const next = history[i + 1]?.to_status;
  if ((status === 'REJECTED' || status === 'FROZEN') && next === 'REFUND_PENDING') {
    return 'processing';
  }
  return customerStatusView(status).label;
}

/**
 * The history as the customer may see it (rule 12). "Under review" appears only while the transfer
 * is under review now; repeats of one label show once, at the time it first applied.
 */
function timelineOf(
  current: CustomerStatusLabel,
  history: readonly { to_status: TransferStatus; at: Date }[],
): TimelineEntry[] {
  const all = history.map((h, i) => ({ label: labelOf(history, i), at: h.at }));
  // Where the current review began (ON_HOLD, then perhaps FROZEN): the only one that is shown.
  let reviewStart = all.length;
  while (current === 'underReview' && all[reviewStart - 1]?.label === 'underReview') reviewStart--;
  return all
    .filter((e, i) => e.label !== 'underReview' || i === reviewStart)
    .filter((e, i, shown) => e.label !== shown[i - 1]?.label)
    .map((e) => ({ label: e.label, at: e.at.toISOString() }));
}

/** GET /v1/customer/transfers/{id}. Another customer's or tenant's transfer is NOT_FOUND. */
export async function getCustomerTransfer(
  deps: TransferReadDeps,
  ctx: TenantContext,
  id: string,
  run: Run,
): Promise<CustomerTransferDetail> {
  if (!ctx.customerId) throw new AppError('FORBIDDEN');
  return run(async (trx, keys) => {
    const { rows } = await sql<Row>`
      select ${columns} from transfer.transfer where id = ${id}::uuid and ${own(ctx)}`.execute(trx);
    const t = rows[0];
    if (!t) throw new AppError('NOT_FOUND');
    const history = await sql<{ to_status: TransferStatus; at: Date }>`
      select to_status, at from transfer.transfer_status_history
      where transfer_id = ${t.id} and tenant_id = ${ctx.tenantId}::uuid order by id`.execute(trx);
    const recipient = await recipientReader(trx, keys)(t.recipient_version_id);
    const terms = await quoteTerms(trx, ctx.tenantId, t.quote_id);
    if (!terms) throw new AppError('INTERNAL_ERROR');
    const now = deps.now?.() ?? new Date();
    const due =
      isOnItsWay(t.status) && t.funds_received_at && terms.latestMinutes
        ? new Date(t.funds_received_at.getTime() + terms.latestMinutes * 60_000)
        : null;
    return {
      ...(await view(trx, ctx, deps, t, recipient)),
      total: { amountMinor: t.total_minor, currency: t.send_currency },
      fee: { amountMinor: terms.feeMinor.toString(), currency: t.send_currency },
      rate: rateDisplay(terms.customerRate, t.receive_currency),
      expectedBy: due && due > now ? due.toISOString() : null,
      timeline: timelineOf(customerStatusView(t.status).label, history.rows),
    };
  });
}

/**
 * GET /v1/customer/transfers/{id}/receipt (C11-03, M16). Only a delivered transfer of the customer's
 * own has one; any other (another customer's, one on its way, held, cancelled or refunded) is
 * NOT_FOUND, so a receipt never tells one state from another (rule 12). Amounts, fee and rate come
 * from the quote snapshot, what was paid from the ledger (BR-TX-02); nothing from compliance.
 */
export async function getCustomerReceipt(
  ctx: TenantContext,
  id: string,
  run: Run,
): Promise<CustomerReceipt> {
  if (!ctx.customerId) throw new AppError('FORBIDDEN');
  return run(async (trx, keys) => {
    const { rows } = await sql<Row>`
      select ${columns} from transfer.transfer
      where id = ${id}::uuid and ${own(ctx)} and status = 'COMPLETED'`.execute(trx);
    const t = rows[0];
    if (!t?.completed_at) throw new AppError('NOT_FOUND');
    const terms = await quoteTerms(trx, ctx.tenantId, t.quote_id);
    const paid = await sql<{ minor: string | null }>`
      select transfer.customer_paid_minor(${t.id}::uuid)::text as minor`.execute(trx);
    if (!terms) throw new AppError('INTERNAL_ERROR');
    const money = (minor: bigint | string) => ({
      amountMinor: minor.toString(),
      currency: t.send_currency,
    });
    const paidMinor = BigInt(paid.rows[0]?.minor ?? '0');
    if (paidMinor !== terms.totalMinor) {
      // BR-TX-02 · rule 2: a delivered transfer should be paid in full; the receipt shows the
      // ledger's figure, and Finance is told (ids only, rule 11).
      console.error(
        JSON.stringify({
          level: 'error',
          msg: 'receipt paid differs from total',
          alert: 'receipt.paid_mismatch',
          tenantId: ctx.tenantId,
          transferId: t.id,
        }),
      );
    }
    return {
      id: t.id,
      ref: t.ref,
      recipient: await recipientReader(trx, keys)(t.recipient_version_id),
      send: money(t.send_minor),
      fee: money(terms.feeMinor),
      total: money(terms.totalMinor),
      paid: money(paidMinor),
      rate: rateDisplay(terms.customerRate, t.receive_currency),
      receive: { amountMinor: t.receive_minor, currency: t.receive_currency },
      payInMethod: t.pay_in_method,
      deliveredAt: t.completed_at.toISOString(),
    };
  });
}
