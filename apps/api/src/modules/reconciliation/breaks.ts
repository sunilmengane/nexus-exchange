// story: P13-02 · screen: S11 (reconciliation breaks) · 09 §12 recon.break · OQ-96 · rules 3, 11, 12,
// 14
// Breaks: what the statement and the ledger disagree on, for Ops. Opened by matching; a break moves
// only through the state machine (core recon-break, DB guard), with its outbox event and audit
// event in the same transaction. The list never carries the counterparty (it can be a person's
// name) and offers only the actions the caller may take now (rule 14): POST_TO_SUSPENSE only for an
// open, unmatched incoming line that no unmatched journal of the same amount could explain (I3)
// and that does not come from a pay-in provider (I-4: it may be a settlement of money already in
// PAYIN_CLEARING), and POST_TO_SUSPENSE_OVERRIDE (a reasoned, audited override, I-B) where either
// could be so, with the reasons (overrideReasons). The counterparty is read only to compare its
// party code with the providers' codes.
import {
  normaliseCounterparty,
  reconBreakTransition,
  type CurrencyCode,
  type MatchWindow,
  type ReconBreakStatus,
} from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';
import { recordPlatformAudit, type AuditDb } from '../audit';
import type { ReconActor } from './actor';

/** How a break was resolved: matched, balanced, or replaced by one with the current amount. */
export type BreakResolution = 'MATCHED' | 'BALANCED' | 'SUPERSEDED';

/** I3: unmatched journals and open ledger-side breaks that may be the same money. */
export interface Candidates {
  readonly journalIds: readonly string[];
  readonly breakIds: readonly string[];
}
export const hasCandidates = (c: Candidates) => c.journalIds.length > 0 || c.breakIds.length > 0;

/** matching.ts findCandidates, bound to the caller's transaction. */
export type CandidateCheck = (
  src: { readonly sourceId: string; readonly currency: CurrencyCode },
  line: { readonly valueDate: string; readonly signedMinor: bigint },
  w: MatchWindow,
) => Promise<Candidates>;

export const BREAK_TYPES = ['UNMATCHED_LINE', 'UNMATCHED_LEDGER', 'BALANCE_DIFFERENCE'] as const;
export type BreakType = (typeof BREAK_TYPES)[number];
export const BREAK_ACTIONS = ['POST_TO_SUSPENSE', 'POST_TO_SUSPENSE_OVERRIDE'] as const;
export type BreakAction = (typeof BREAK_ACTIONS)[number];
/**
 * Why posting needs the override: an unmatched ledger entry of the same amount (I3), or the line
 * comes from a pay-in provider whose money may already be in PAYIN_CLEARING (I-4).
 */
export const OVERRIDE_REASONS = ['UNMATCHED_CANDIDATE', 'PAYIN_PROVIDER'] as const;
export type OverrideReason = (typeof OVERRIDE_REASONS)[number];

/** I-4: the line's party code when it is one of the pay-in providers' (PAYIN_CLEARING) codes. */
export function payInProviderOf(
  counterparty: string | null,
  providers: ReadonlySet<string>,
): string | null {
  const code = normaliseCounterparty(counterparty);
  return code !== null && providers.has(code) ? code : null;
}

export interface OpenedBreak {
  readonly id: string;
  readonly ref: string;
  readonly type: BreakType;
}

export interface BreakView {
  readonly id: string;
  /** BRK-{n}, as Ops quote it. */
  readonly ref: string;
  readonly type: BreakType;
  readonly status: ReconBreakStatus;
  readonly source: { readonly code: string; readonly provider: string };
  /** Signed: money into the account is positive (a balance difference: statement less ledger). */
  readonly amount: { readonly amountMinor: string; readonly currency: CurrencyCode };
  readonly valueDate: string;
  readonly openedAt: string;
  readonly line: {
    readonly id: string;
    readonly reference: string | null;
    readonly direction: 'CREDIT' | 'DEBIT';
    readonly valueDate: string;
  } | null;
  readonly journal: { readonly id: string; readonly eventType: string } | null;
  /** P-12: where an unmatched incoming line was posted in SUSPENSE_UNMATCHED. */
  readonly suspense: { readonly journalId: string } | null;
  readonly actions: BreakAction[];
  /** Set when actions offer POST_TO_SUSPENSE_OVERRIDE: why the plain posting is refused. */
  readonly overrideReasons: OverrideReason[];
}

export interface BreakDraft {
  readonly sourceId: string;
  readonly statementId: string | null;
  readonly statementLineId?: string;
  readonly journal?: { readonly id: string; readonly eventType: string };
  readonly type: BreakType;
  readonly amountMinor: bigint;
  readonly currency: CurrencyCode;
  readonly valueDate: string;
}

/** Opens a break unless one is already open or closed for the same thing; null if it existed. */
export async function openBreak(
  trx: Transaction<unknown>,
  b: BreakDraft,
): Promise<OpenedBreak | null> {
  const { rows } = await sql<{ id: string; ref: string }>`
    insert into recon.break (source_id, statement_id, statement_line_id, journal_id,
      journal_event_type, type, amount_minor, currency, value_date)
    values (${b.sourceId}::uuid, ${b.statementId}::uuid, ${b.statementLineId ?? null}::uuid,
      ${b.journal?.id ?? null}::uuid, ${b.journal?.eventType ?? null}, ${b.type},
      ${b.amountMinor.toString()}::bigint, ${b.currency}, ${b.valueDate}::date)
    on conflict do nothing
    returning id, ref::text`.execute(trx);
  const r = rows[0];
  return r ? { id: r.id, ref: `BRK-${r.ref}`, type: b.type } : null;
}

/**
 * OPEN -> RESOLVED with a resolution code, its outbox event and audit event; staff who caused it
 * (an import, a suspense posting) are the resolver, a scheduled job is not a person (null).
 * No version column: every writer of a break holds the source's advisory lock (lockSource) and
 * then the row lock taken here, so two resolutions of one break cannot interleave, and the state
 * machine refuses a second move from RESOLVED.
 */
export async function resolveBreak(
  trx: Transaction<unknown>,
  actor: ReconActor,
  breakId: string,
  resolution: BreakResolution,
): Promise<void> {
  const { rows } = await sql<{ status: ReconBreakStatus }>`
    select status from recon.break where id = ${breakId}::uuid for update`.execute(trx);
  const status = rows[0]?.status;
  if (!status) return;
  const move = reconBreakTransition(status, 'RESOLVED');
  const by = actor.ctx.actorType === 'PLATFORM_STAFF' ? (actor.ctx.actorId ?? null) : null;
  await sql`
    update recon.break set status = ${move.to}, resolution = ${resolution}, resolved_at = now(),
      resolved_by = ${by}::uuid
    where id = ${breakId}::uuid`.execute(trx);
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (null, 'recon_break', ${breakId}, ${move.outboxEvent},
            ${JSON.stringify({ breakId, from: move.from, to: move.to, resolution })}::jsonb)`.execute(
    trx,
  );
  await recordPlatformAudit(trx as Transaction<AuditDb>, actor.ctx, actor.meta, {
    action: 'recon.break.resolved',
    targetType: 'recon_break',
    targetId: breakId,
    before: { status: move.from },
    after: { status: move.to, resolution },
  });
}

interface BreakRow {
  id: string;
  ref: string;
  type: BreakType;
  status: ReconBreakStatus;
  source_id: string;
  source_code: string;
  provider: string;
  amount_minor: string;
  currency: CurrencyCode;
  value_date: string;
  opened_at: Date;
  line_id: string | null;
  line_reference: string | null;
  line_direction: 'CREDIT' | 'DEBIT' | null;
  line_value_date: string | null;
  line_amount: string | null;
  line_counterparty: string | null;
  line_matched: boolean;
  journal_id: string | null;
  journal_event_type: string | null;
  suspense_journal_id: string | null;
}

const SELECT = sql`
  select b.id, b.ref::text, b.type, b.status, b.source_id, s.code as source_code, s.provider,
         b.amount_minor::text, b.currency, to_char(b.value_date, 'YYYY-MM-DD') as value_date,
         b.opened_at, l.id as line_id, l.reference as line_reference, l.direction as line_direction,
         to_char(l.value_date, 'YYYY-MM-DD') as line_value_date, l.amount_minor::text as line_amount,
         l.counterparty as line_counterparty,
         exists (select 1 from recon.match m where m.statement_line_id = l.id) as line_matched,
         b.journal_id, b.journal_event_type, b.suspense_journal_id
  from recon.break b
  join recon.statement_source s on s.id = b.source_id
  left join recon.statement_line l on l.id = b.statement_line_id`;

/** Could the row be posted to suspense, before the candidate check (I3)? */
const suspenseShaped = (r: BreakRow) =>
  r.status === 'OPEN' &&
  r.type === 'UNMATCHED_LINE' &&
  r.line_direction === 'CREDIT' &&
  r.line_value_date !== null &&
  r.line_amount !== null &&
  !r.line_matched &&
  r.suspense_journal_id === null;

interface SuspenseOffer {
  readonly action: BreakAction;
  readonly reasons: OverrideReason[];
}

/**
 * The suspense action the caller may take on each row: POST_TO_SUSPENSE when no candidate journal
 * exists (I3) and the line is not from a pay-in provider (I-4), POST_TO_SUSPENSE_OVERRIDE with the
 * reasons when either is so (I-B). The candidate check runs once per
 * shaped row (an open, unmatched incoming line; a page holds at most 200 rows and few are shaped).
 * Accepted for v1: batching it by currency and date range is worth it only with live volumes.
 */
async function suspenseActions(
  rows: readonly BreakRow[],
  post: PostCheck | null,
): Promise<ReadonlyMap<string, SuspenseOffer>> {
  const actions = new Map<string, SuspenseOffer>();
  if (!post) return actions;
  for (const r of rows) {
    if (!suspenseShaped(r) || r.line_value_date === null || r.line_amount === null) continue;
    const candidates = await post.candidate(
      { sourceId: r.source_id, currency: r.currency },
      { valueDate: r.line_value_date, signedMinor: BigInt(r.line_amount) },
      post.window,
    );
    const reasons = overrideReasonsFor(
      candidates,
      payInProviderOf(r.line_counterparty, post.payInProviders),
    );
    actions.set(r.id, {
      action: reasons.length > 0 ? 'POST_TO_SUSPENSE_OVERRIDE' : 'POST_TO_SUSPENSE',
      reasons,
    });
  }
  return actions;
}

/** Why a posting needs the override (empty: it does not). */
export function overrideReasonsFor(
  candidates: Candidates,
  payInProvider: string | null,
): OverrideReason[] {
  const reasons: OverrideReason[] = [];
  if (hasCandidates(candidates)) reasons.push('UNMATCHED_CANDIDATE');
  if (payInProvider !== null) reasons.push('PAYIN_PROVIDER');
  return reasons;
}

/** Given when the caller may post to suspense (platform.recon.suspense.post). */
export interface PostCheck {
  readonly window: MatchWindow;
  readonly candidate: CandidateCheck;
  /** I-4: party codes of the PAYIN_CLEARING accounts (card acquirers, open banking providers). */
  readonly payInProviders: ReadonlySet<string>;
}

function view(r: BreakRow, offer: SuspenseOffer | undefined): BreakView {
  return {
    id: r.id,
    ref: `BRK-${r.ref}`,
    type: r.type,
    status: r.status,
    source: { code: r.source_code, provider: r.provider },
    amount: { amountMinor: r.amount_minor, currency: r.currency },
    valueDate: r.value_date,
    openedAt: r.opened_at.toISOString(),
    line:
      r.line_id && r.line_direction && r.line_value_date
        ? {
            id: r.line_id,
            reference: r.line_reference,
            direction: r.line_direction,
            valueDate: r.line_value_date,
          }
        : null,
    journal:
      r.journal_id && r.journal_event_type
        ? { id: r.journal_id, eventType: r.journal_event_type }
        : null,
    suspense: r.suspense_journal_id ? { journalId: r.suspense_journal_id } : null,
    actions: offer ? [offer.action] : [],
    overrideReasons: offer ? offer.reasons : [],
  };
}

export async function getBreak(
  trx: Transaction<unknown>,
  id: string,
  post: PostCheck | null,
): Promise<BreakView | null> {
  const { rows } = await sql<BreakRow>`${SELECT} where b.id = ${id}::uuid`.execute(trx);
  const actions = await suspenseActions(rows, post);
  return rows[0] ? view(rows[0], actions.get(rows[0].id)) : null;
}

export interface BreakPageQuery {
  readonly status: ReconBreakStatus;
  readonly limit: number;
  /** The last ref of the previous page (BRK-{n} or n). */
  readonly cursor?: string | null;
  /** Set when the caller may post a line to suspense (adds POST_TO_SUSPENSE where it applies). */
  readonly post: PostCheck | null;
}

/** Oldest first (Ops work the queue by age, 10 §7: > 2 business days escalate). */
export async function listBreakPage(
  trx: Transaction<unknown>,
  q: BreakPageQuery,
): Promise<{ data: BreakView[]; nextCursor: string | null }> {
  const after = q.cursor ? BigInt(q.cursor.replace(/^BRK-/, '')) : 0n;
  const { rows } = await sql<BreakRow>`
    ${SELECT}
    where b.status = ${q.status} and b.ref > ${after.toString()}::bigint
    order by b.ref limit ${q.limit + 1}`.execute(trx);
  const shown = rows.slice(0, q.limit);
  const actions = await suspenseActions(shown, q.post);
  const page = shown.map((r) => view(r, actions.get(r.id)));
  const last = page[page.length - 1];
  return { data: page, nextCursor: rows.length > q.limit && last ? last.ref : null };
}
