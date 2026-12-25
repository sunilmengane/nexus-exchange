// story: P8-01, P4-04 · 09 §11 · BR-TR-25 · rules 4, 12 · compliance.transfer_check: the screening
// result of a transfer (and of a recipient the customer corrected a failed payout to, one row per
// screening of that version) and the decision on a hold. The transfers module moves the transfer; this records why.
// The tenant filters matter: workers run as app_platform, which sees every tenant.
import { AppError } from '@nexus/core';
import { sql, type ActorType, type TenantContext, type Transaction } from '@nexus/db';
import type { CheckOutcome, SubjectsResult } from './screen-subjects';

export async function checkOutcome(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
): Promise<CheckOutcome | null> {
  const { rows } = await sql<{ outcome: CheckOutcome }>`
    select outcome from compliance.transfer_check
    where transfer_id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid
      and recipient_version_id is null`.execute(trx);
  return rows[0]?.outcome ?? null;
}

/**
 * True when the transfer may go on to FX: screened clear, or a complete potential match that a
 * person released. No result on file is never cleared (BR-TR-20).
 *
 * With `corrected` (BR-TR-25: the customer corrected the recipient of a failed or returned payout,
 * and that version is now pinned), the corrected recipient must ALSO have been screened again since
 * the correction, with the newest such check cleared: the transfer's own check is for the people it
 * started with.
 */
export async function screeningCleared(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
  corrected?: { readonly recipientVersionId: string; readonly since: Date },
): Promise<boolean> {
  const { rows } = await sql`
    select 1 from compliance.transfer_check
    where transfer_id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid
      and recipient_version_id is null and complete
      and (outcome = 'CLEAR' or decided_by is not null)`.execute(trx);
  if (rows.length === 0) return false;
  if (!corrected) return true;
  const check = await recipientCheck(trx, tenantId, transferId, corrected);
  return check !== null && check.complete && (check.outcome === 'CLEAR' || check.decided);
}

/** The newest screening of a corrected recipient version, made since the correction, or null. */
export interface RecipientCheck {
  readonly id: string;
  readonly outcome: CheckOutcome;
  readonly complete: boolean;
  readonly decided: boolean;
}

export async function recipientCheck(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
  corrected: { readonly recipientVersionId: string; readonly since: Date },
): Promise<RecipientCheck | null> {
  const { rows } = await sql<{
    id: string;
    outcome: CheckOutcome;
    complete: boolean;
    decided: boolean;
  }>`
    select id, outcome, complete, decided_by is not null as decided
    from compliance.transfer_check
    where transfer_id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid
      and recipient_version_id = ${corrected.recipientVersionId}::uuid
      and created_at >= ${corrected.since}
    order by created_at desc, id desc limit 1`.execute(trx);
  return rows[0] ?? null;
}

/** Records the screening of a corrected recipient version (BR-TR-25). The worker only (rule 12). */
export async function recordRecipientCheck(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
  recipientVersionId: string,
  result: SubjectsResult,
): Promise<void> {
  await sql`insert into compliance.transfer_check
      (tenant_id, transfer_id, recipient_version_id, outcome, complete)
    values (${tenantId}, ${transferId}, ${recipientVersionId}::uuid, ${result.outcome},
            ${result.complete})`.execute(trx);
}

/**
 * True when a person could release this hold now: a complete, undecided potential match is on file
 * (the same condition decideHold() enforces). Lets a route offer or refuse the action honestly.
 * With `corrected`, the hold is that of a corrected recipient (its newest check since the correction).
 */
export async function screeningDecidable(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
  corrected?: { readonly recipientVersionId: string; readonly since: Date },
): Promise<boolean> {
  if (corrected) {
    const check = await recipientCheck(trx, tenantId, transferId, corrected);
    return (
      check !== null && check.outcome === 'POTENTIAL_MATCH' && check.complete && !check.decided
    );
  }
  const { rows } = await sql`
    select 1 from compliance.transfer_check
    where transfer_id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid
      and recipient_version_id is null
      and outcome = 'POTENTIAL_MATCH' and complete and decided_by is null`.execute(trx);
  return rows.length > 0;
}

export async function recordCheck(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
  result: SubjectsResult,
): Promise<void> {
  await sql`insert into compliance.transfer_check (tenant_id, transfer_id, outcome, complete)
    values (${tenantId}, ${transferId}, ${result.outcome}, ${result.complete})`.execute(trx);
}

/** A hold is decided by a person who works for the tenant or the platform, nobody else. */
const DECIDERS: readonly ActorType[] = ['TENANT_STAFF', 'PLATFORM_STAFF'];

/**
 * Records who released a held transfer and why, locking the row. Throws unless there is an
 * undecided potential match on file
 * and everyone was screened (BR-TR-20). WHO of the staff may do this is the caller's check.
 */
export async function decideHold(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
  reason: string,
  /** A corrected recipient's hold (BR-TR-25): its newest check since the correction. */
  corrected?: { readonly recipientVersionId: string; readonly since: Date },
): Promise<string> {
  if (!ctx.actorId || !DECIDERS.includes(ctx.actorType)) throw new AppError('FORBIDDEN');
  const why = reason.trim();
  if (!why || why.length > 500) {
    throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'reason', code: 'REQUIRED' }] });
  }
  const target = corrected
    ? (await recipientCheck(trx, ctx.tenantId, transferId, corrected))?.id
    : undefined;
  if (corrected && !target) throw new AppError('INVALID_STATE_TRANSITION');
  const { rows } = await sql`
    update compliance.transfer_check
    set decided_by = ${ctx.actorId}::uuid, decision_reason = ${why}, decided_at = now()
    where transfer_id = ${transferId}::uuid and tenant_id = ${ctx.tenantId}::uuid
      and ${target ? sql`id = ${target}::uuid` : sql`recipient_version_id is null`}
      and outcome = 'POTENTIAL_MATCH' and complete and decided_by is null
    returning id`.execute(trx);
  if (rows.length === 0) throw new AppError('INVALID_STATE_TRANSITION');
  return why;
}
