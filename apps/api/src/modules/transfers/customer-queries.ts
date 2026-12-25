// story: C11-01 · screens W04, M15 · 11 §1 (cursor pagination, filters), §3.2 (GET
// /v1/customer/transfers, /{id}), §5 · 07 §1.1 · BR-RC-05 · rules 4, 11, 12, 13
// The signed-in customer's transfers, read inside their withTenant() transaction. Only the customer
// view leaves here (rule 12): no raw state, history event, reason or actor. The timeline is labels
// and times, and it forgets reviews that are over, so a released or rejected hold cannot be told
// apart from automated checks.
import {
  AppError,
  TRANSFER_STATUSES,
  customerStatusView,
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
import { quoteLockExpiresAt } from '../pricing';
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
}

export interface TimelineEntry {
  readonly label: CustomerStatusLabel;
  readonly at: string;
}

export interface CustomerTransferDetail extends CustomerTransferView {
  /** What the customer pays: amount sent plus fee (the Pay by card link shows it). */
  readonly total: { readonly amountMinor: string; readonly currency: string };
  readonly timeline: TimelineEntry[];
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
  created_at`;

/** The 07 §1.2 moves the server would accept now: the same checks as pay and cancel. */
async function actionsFor(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  deps: TransferReadDeps,
  t: Row,
): Promise<CustomerTransferView['actions']> {
  // BR-TR-12: the money has arrived and the rate moved; the customer chooses (C11-04).
  if (t.status === 'REQUOTE_REQUIRED') return ['ACCEPT_REQUOTE', 'REFUND'];
  // BR-TR-25, BR-TR-26: a payout that failed or came back: fix the recipient, or take the money back.
  // No REFUND while a payout reference replaced after "not found" may still be paid (OQ-88 g, I-3).
  if (t.status === 'PAYOUT_FAILED' || t.status === 'RETURNED') {
    return (await replacedWatchRunning(trx, ctx.tenantId, t.id))
      ? ['CORRECT_RECIPIENT']
      : ['CORRECT_RECIPIENT', 'REFUND'];
  }
  if (t.status !== 'AWAITING_PAYMENT') return [];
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
  { limit, cursor, filter, q, createdFrom }: TransferListQuery,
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
    // Recipient names are encrypted, so a search reads all of the customer's rows and matches here.
    const page = search ? sql`` : sql`limit ${limit + 1}`;
    const { rows } = await sql<Row>`
      select ${columns} from transfer.transfer
      where ${own(ctx)} and status = any(${statuses as TransferStatus[]}) ${after} ${since}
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
 * The history as the customer may see it (rule 12). "Under review" appears only while the transfer
 * is under review now; repeats of one label show once, at the time it first applied.
 */
function timelineOf(
  current: CustomerStatusLabel,
  history: readonly { to_status: TransferStatus; at: Date }[],
): TimelineEntry[] {
  const all = history.map((h) => ({ label: customerStatusView(h.to_status).label, at: h.at }));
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
    return {
      ...(await view(trx, ctx, deps, t, recipient)),
      total: { amountMinor: t.total_minor, currency: t.send_currency },
      timeline: timelineOf(customerStatusView(t.status).label, history.rows),
    };
  });
}
