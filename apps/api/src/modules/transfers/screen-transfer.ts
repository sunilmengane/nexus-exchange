// story: P8-01 · 07 §0, §1.2 · BR-TR-20 · rules 3, 4, 6, 12, 13
// Screens a funded transfer's sender and recipient, in the three steps of 07 §0:
//   1. one transaction: FUNDS_RECEIVED -> SCREENING (the recorded intent), committed;
//   2. the provider calls, outside any transaction, with a reference derived from the transfer;
//   3. one transaction: the result row, and READY_FOR_FX or ON_HOLD.
// The compliance module screens and records; this moves the transfer (08 §4).
// It fails closed: only clear answers for both release the transfer. A potential match holds it,
// even if the other check failed. Otherwise a missing name, a provider error or an unknown answer
// throws, so the transfer stays SCREENING and the message is retried (then dead-lettered with an
// alert). A re-run finds SCREENING and screens again with the same reference (a read-only
// question); once the transfer has moved on, nothing happens.
import { type TenantContext, type Transaction } from '@nexus/db';
import type { TenantKeys } from '../../security';
import { checkOutcome, openCase, recordCheck, screenSubjects } from '../compliance';
import { customerScreeningSubject } from '../customers';
import type { ScreeningPort } from '../integrations';
import { recipientScreeningSubject } from '../recipients';
import { advanceTransfer } from './advance';
import { transferForScreening } from './for-screening';

/** The events that take a transfer to FUNDS_RECEIVED: the ones the screening consumer reads. */
export const SCREENING_EVENTS = [
  'transfer.funds_settled',
  'transfer.wallet_debited',
  'transfer.requote_accepted',
] as const;

export interface ScreeningEvent {
  readonly tenant_id: string | null;
  readonly aggregate_id: string;
}

export interface ScreenTransferDeps {
  readonly screening: ScreeningPort;
  readonly keys: (trx: Transaction<unknown>, tenantId: string) => Promise<TenantKeys>;
  /** Runs `fn` in one transaction of its own. */
  readonly transaction: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;
}

/** Ids only (rule 11). */
function alert(name: string, tenantId: string, transferId: string): void {
  console.error(
    JSON.stringify({
      level: 'error',
      msg: 'screening needs attention',
      alert: name,
      tenantId,
      transferId,
    }),
  );
}

/** Step 1. Returns what to screen, or null when the transfer is past screening. */
async function start(deps: ScreenTransferDeps, ctx: TenantContext, transferId: string) {
  return deps.transaction(async (trx) => {
    const t = await transferForScreening(trx, ctx.tenantId, transferId);
    if (!t) throw new Error('screening: no such transfer');
    if (t.status === 'FUNDS_RECEIVED') {
      await advanceTransfer(trx, ctx, transferId, 'startScreening', 'SCREENING');
    } else if (t.status !== 'SCREENING') {
      return null;
    }
    const keys = await deps.keys(trx, ctx.tenantId);
    const sender = await customerScreeningSubject(trx, keys, ctx.tenantId, t.customerId);
    const recipient = await recipientScreeningSubject(
      trx,
      keys,
      ctx.tenantId,
      t.recipientVersionId,
    );
    if (!sender || !recipient) throw new Error('screening: a party has no name to screen');
    return [
      { ref: `${transferId}:SENDER`, ...sender },
      { ref: `${transferId}:RECIPIENT`, ...recipient },
    ];
  });
}

/** The event that took a transfer to FUNDS_RECEIVED. */
export async function screenTransfer(
  deps: ScreenTransferDeps,
  event: ScreeningEvent,
): Promise<void> {
  const tenantId = event.tenant_id;
  if (!tenantId) throw new Error('screening: event without a tenant');
  const transferId = event.aggregate_id;
  const ctx: TenantContext = { tenantId, actorType: 'SYSTEM', actorId: null };

  const subjects = await start(deps, ctx, transferId);
  if (!subjects) return;

  const result = await screenSubjects(deps.screening, subjects);
  const { outcome } = result;
  if (!result.complete) alert('screening.incomplete_hold', tenantId, transferId);

  await deps.transaction(async (trx) => {
    const t = await transferForScreening(trx, tenantId, transferId);
    if (!t) return;
    const recorded = await checkOutcome(trx, tenantId, transferId);
    const lateMatch = outcome === 'POTENTIAL_MATCH' && recorded === 'CLEAR';
    // Another run cleared it and this one found a match: Ops must look. Hold it if still possible.
    if (lateMatch) alert('screening.match_after_clear', tenantId, transferId);
    if (t.status !== 'SCREENING') return;
    if (!recorded) await recordCheck(trx, tenantId, transferId, result);
    const moved =
      outcome === 'CLEAR' && recorded !== 'POTENTIAL_MATCH'
        ? await advanceTransfer(trx, ctx, transferId, 'screeningClear', 'READY_FOR_FX')
        : await advanceTransfer(trx, ctx, transferId, 'screeningHit', 'ON_HOLD');
    if (!moved) throw new Error('screening: the transfer could not be moved');
    // P8-03: a hold is a case, opened in the same transaction as the move (exactly one per hold).
    if (moved.to === 'ON_HOLD') await openCase(trx, ctx, transferId, 'SCREENING_HIT', t);
  });
}
