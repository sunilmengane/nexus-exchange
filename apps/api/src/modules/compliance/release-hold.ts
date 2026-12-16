// story: P8-01 · 07 §1.2 (ON_HOLD -release-> READY_FOR_FX) · rules 3, 12 · Releases a held transfer
// inside the caller's transaction and records who and why. WHO may release (permission CF-08,
// approval) is decided by the route that calls this (Task 10): there is none yet.
import { AppError } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { advanceTransfer } from '../transfers';

export async function releaseHold(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
  reason: string,
): Promise<void> {
  // A release is always a person's decision.
  if (!ctx.actorId || ctx.actorType === 'SYSTEM' || ctx.actorType === 'CUSTOMER') {
    throw new AppError('FORBIDDEN');
  }
  const why = reason.trim();
  if (!why || why.length > 500) {
    throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'reason', code: 'REQUIRED' }] });
  }
  const moved = await advanceTransfer(trx, ctx, transferId, 'release', 'READY_FOR_FX', why);
  if (!moved) throw new AppError('INVALID_STATE_TRANSITION');
  const { rows } = await sql`
    update compliance.transfer_check
    set decided_by = ${ctx.actorId}::uuid, decision_reason = ${why}, decided_at = now()
    where transfer_id = ${transferId}::uuid and tenant_id = ${ctx.tenantId}::uuid
      and outcome = 'POTENTIAL_MATCH'
    returning id`.execute(trx);
  // Held without a screening match on file: not something this path may release.
  if (rows.length === 0) throw new AppError('INVALID_STATE_TRANSITION');
}
