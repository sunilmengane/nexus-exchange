// story: P13-02 · 10 §3 P-12 · 10 §7 · 02 §4.3 · OQ-70, OQ-96 · rules 1, 2, 11, 14
// Money the bank received that no journal explains: a person posts it to suspense (P-12: Dr
// SAFEGUARD_BANK / Cr SUSPENSE_UNMATCHED, the line's value date), so the ledger shows it while it is
// identified. The line is then matched to that journal (MANUAL, by that person) and the break keeps
// a link to it; the break stays OPEN until the money is matched to its owner or refunded (S10-04,
// not built here). Posting twice is the same journal (ledger key UNMATCHED_FUNDS:LINE-{lineId}: the
// reference id names a statement line, so it cannot meet a P-12 keyed on anything else; 10 §1.3
// allows no ':' inside a reference id).
// Never for money out, for a line already matched, or for a closed break; and never while a
// SAFEGUARD_BANK journal of the same amount within the match window is still unmatched (409
// CANDIDATE_EXISTS, I3): that money may be the journal's, and posting it would count it twice.
// Nor, without an override, for a line whose counterparty is a pay-in provider's party code (409
// PAYIN_SETTLEMENT_POSSIBLE, I-4): card pay-ins and T6 suspense sit in PAYIN_CLEARING and no
// posting sweeps it to SAFEGUARD_BANK yet (OQ-96 i), so a provider's settlement credit is money the
// ledger already holds.
// A person who has checked can override either with a reason (I-B, OQ-96 d): one person in v1,
// audited with the candidate ids and the provider code, and alerted (recon.suspense_override).
// Serialised with matching by the source's advisory lock (M1).
import { AppError } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';
import { recordPlatformAudit, type AuditDb } from '../audit';
import { LedgerService } from '../ledger';
import type { ReconActor } from './actor';
import {
  getBreak,
  listBreakPage,
  overrideReasonsFor,
  payInProviderOf,
  type BreakView,
  type PostCheck,
  type BreakPageQuery,
} from './breaks';
import {
  findCandidates,
  checkBalances,
  lockSource,
  matchWindow,
  mirroredAccount,
  statementFacts,
  type MatchOptions,
} from './matching';

async function postCheck(trx: Transaction<unknown>, options: MatchOptions): Promise<PostCheck> {
  return {
    window: await matchWindow(trx, options),
    candidate: (src, line, w) => findCandidates(trx, src, line, w),
    payInProviders: await LedgerService.platformAccountParties(trx, 'PAYIN_CLEARING'),
  };
}

export interface BreakListQuery extends Omit<BreakPageQuery, 'post'> {
  /** The caller has platform.recon.suspense.post (adds POST_TO_SUSPENSE where it applies). */
  readonly canPost: boolean;
  readonly holidays?: ReadonlySet<string>;
}

/** Oldest first (Ops work the queue by age, 10 §7: > 2 business days escalate). */
export async function listBreaks(trx: Transaction<unknown>, q: BreakListQuery) {
  const post = q.canPost ? await postCheck(trx, q.holidays ? { holidays: q.holidays } : {}) : null;
  return listBreakPage(trx, { status: q.status, limit: q.limit, cursor: q.cursor ?? null, post });
}

export interface SuspenseOptions extends MatchOptions {
  /** I-B: post although an unmatched ledger entry may be this money (the reason says why not). */
  readonly override?: boolean;
}

/** The same rule as the route and the console: 10 to 500 characters. */
const REASON_MIN = 10;
const REASON_MAX = 500;

export async function postBreakToSuspense(
  trx: Transaction<unknown>,
  actor: ReconActor,
  breakId: string,
  /** Why the person posts it (audited). */
  reason: string,
  options: SuspenseOptions = {},
): Promise<BreakView> {
  const { actorType, actorId } = actor.ctx;
  if (actorType !== 'PLATFORM_STAFF' || !actorId) throw new AppError('FORBIDDEN');
  const why = reason.trim();
  if (why.length < REASON_MIN || why.length > REASON_MAX) {
    throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'reason', code: 'LENGTH' }] });
  }
  const { rows: found } = await sql<{ source_id: string }>`
    select source_id from recon.break where id = ${breakId}::uuid`.execute(trx);
  if (!found[0]) throw new AppError('NOT_FOUND');
  // M1: the source's lock first, as matching takes it, then the break's row.
  await lockSource(trx, found[0].source_id);
  const { rows } = await sql<{
    ref: string;
    status: string;
    type: string;
    suspense_journal_id: string | null;
    line_id: string | null;
    direction: string | null;
    amount_minor: string | null;
    currency: string;
    value_date: string | null;
    statement_id: string | null;
    counterparty: string | null;
    line_matched: boolean;
  }>`
    select b.ref::text, b.status, b.type, b.suspense_journal_id, l.id as line_id, l.direction,
           l.amount_minor::text, b.currency, to_char(l.value_date, 'YYYY-MM-DD') as value_date,
           l.statement_id, l.counterparty,
           exists (select 1 from recon.match m where m.statement_line_id = l.id) as line_matched
    from recon.break b left join recon.statement_line l on l.id = b.statement_line_id
    where b.id = ${breakId}::uuid
    for update of b`.execute(trx);
  const b = rows[0];
  if (!b) throw new AppError('NOT_FOUND');
  const post = await postCheck(trx, options.holidays ? { holidays: options.holidays } : {});
  const view = async () => {
    const shown = await getBreak(trx, breakId, post);
    if (!shown) throw new AppError('NOT_FOUND');
    return shown;
  };
  if (b.suspense_journal_id) return view();
  if (
    b.status !== 'OPEN' ||
    b.type !== 'UNMATCHED_LINE' ||
    b.direction !== 'CREDIT' ||
    b.line_matched ||
    !b.line_id ||
    !b.amount_minor ||
    !b.value_date ||
    !b.statement_id
  ) {
    throw new AppError('INVALID_STATE_TRANSITION', {
      detail: 'Only an open, unmatched incoming statement line can be posted to suspense.',
    });
  }
  const s = await statementFacts(trx, b.statement_id);
  if (!s) throw new Error('recon: no such statement');
  const amountMinor = BigInt(b.amount_minor);
  const candidates = await post.candidate(
    { sourceId: s.sourceId, currency: s.currency },
    { valueDate: b.value_date, signedMinor: amountMinor },
    post.window,
  );
  const payInProvider = payInProviderOf(b.counterparty, post.payInProviders);
  const reasons = overrideReasonsFor(candidates, payInProvider);
  const overridden = reasons.length > 0;
  if (overridden && !options.override) {
    if (payInProvider !== null) {
      throw new AppError('PAYIN_SETTLEMENT_POSSIBLE', {
        detail:
          'The line comes from a pay-in provider: it may settle money the ledger already holds in PAYIN_CLEARING. Post with an override and a reason only once checked.',
      });
    }
    throw new AppError('CANDIDATE_EXISTS', {
      detail:
        'A ledger entry of the same amount near this date is still unmatched; match it, or post with an override and a reason.',
    });
  }
  const bank = await mirroredAccount(trx, s.currency);
  const suspense = await LedgerService.resolvePlatformAccount(trx, 'SUSPENSE_UNMATCHED', {
    currency: s.currency,
  });
  const journalId = await LedgerService.postPlatform(trx, {
    idempotencyKey: `UNMATCHED_FUNDS:LINE-${b.line_id}`,
    eventType: 'UNMATCHED_FUNDS',
    // Whose money it is, is what nobody knows yet (10 §1.4: platform movement). It cannot be
    // cleared to a customer until S10-04 moves it to a tenant (OQ-96 f).
    tenantId: null,
    reference: { type: 'statement_line', id: `LINE-${b.line_id}` },
    valueDate: b.value_date,
    lines: [
      { account: bank, side: 'DEBIT', amountMinor, currency: s.currency },
      { account: suspense, side: 'CREDIT', amountMinor, currency: s.currency },
    ],
  });
  await sql`
    insert into recon.match (statement_line_id, journal_id, journal_value_date, reference_type,
      reference_id, method, matched_by)
    values (${b.line_id}::uuid, ${journalId}::uuid, ${b.value_date}::date, 'statement_line',
      ${`LINE-${b.line_id}`}, 'MANUAL', ${actorId}::uuid)`.execute(trx);
  await sql`
    update recon.break set suspense_journal_id = ${journalId}::uuid
    where id = ${breakId}::uuid`.execute(trx);
  await recordPlatformAudit(trx as Transaction<AuditDb>, actor.ctx, actor.meta, {
    action: 'recon.break.post_to_suspense',
    targetType: 'recon_break',
    targetId: breakId,
    reason: why,
    after: { journalId, amountMinor: amountMinor.toString(), currency: s.currency, overridden },
  });
  if (overridden) {
    const ids = {
      overrideReasons: reasons,
      candidateJournalIds: [...candidates.journalIds],
      candidateBreakIds: [...candidates.breakIds],
      ...(payInProvider === null ? {} : { payInProvider }),
    };
    await recordPlatformAudit(trx as Transaction<AuditDb>, actor.ctx, actor.meta, {
      action: 'recon.break.suspense_override',
      targetType: 'recon_break',
      targetId: breakId,
      reason: why,
      after: { journalId, ...ids },
    });
    // Structured alert line (like recon.difference): ids and amounts only, never line data.
    console.error(
      JSON.stringify({
        level: 'error',
        msg: 'suspense posted with an override',
        alert: 'recon.suspense_override',
        source: s.sourceCode,
        breakRef: `BRK-${b.ref}`,
        journalId,
        amountMinor: amountMinor.toString(),
        currency: s.currency,
        ...ids,
      }),
    );
  }
  // The ledger now holds the money: the source's balance differences may have changed.
  await checkBalances(
    trx,
    { sourceId: s.sourceId, sourceCode: s.sourceCode, currency: s.currency },
    actor,
    post.window,
    null,
  );
  return view();
}
