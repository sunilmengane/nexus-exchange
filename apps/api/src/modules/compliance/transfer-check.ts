// story: P8-01 · 09 §11 · rules 4, 12 · compliance.transfer_check: the screening result of a
// transfer and the decision on a hold. The transfers module moves the transfer; this records why.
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
    where transfer_id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid`.execute(trx);
  return rows[0]?.outcome ?? null;
}

/**
 * True when the transfer may go on to FX: screened clear, or a complete potential match that a
 * person released. No result on file is never cleared (BR-TR-20).
 */
export async function screeningCleared(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
): Promise<boolean> {
  const { rows } = await sql`
    select 1 from compliance.transfer_check
    where transfer_id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid and complete
      and (outcome = 'CLEAR' or decided_by is not null)`.execute(trx);
  return rows.length > 0;
}

/**
 * True when a person could release this hold now: a complete, undecided potential match is on file
 * (the same condition decideHold() enforces). Lets a route offer or refuse the action honestly.
 */
export async function screeningDecidable(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
): Promise<boolean> {
  const { rows } = await sql`
    select 1 from compliance.transfer_check
    where transfer_id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid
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
): Promise<string> {
  if (!ctx.actorId || !DECIDERS.includes(ctx.actorType)) throw new AppError('FORBIDDEN');
  const why = reason.trim();
  if (!why || why.length > 500) {
    throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'reason', code: 'REQUIRED' }] });
  }
  const { rows } = await sql`
    update compliance.transfer_check
    set decided_by = ${ctx.actorId}::uuid, decision_reason = ${why}, decided_at = now()
    where transfer_id = ${transferId}::uuid and tenant_id = ${ctx.tenantId}::uuid
      and outcome = 'POTENTIAL_MATCH' and complete and decided_by is null
    returning id`.execute(trx);
  if (rows.length === 0) throw new AppError('INVALID_STATE_TRANSITION');
  return why;
}
