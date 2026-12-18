// story: P8-01 · 07 §1.2 (ON_HOLD -release-> READY_FOR_FX) · rules 3, 12 · Releases a held transfer
// inside the caller's transaction. WHO may release (permission CF-08, approval) is decided by the
// route that calls this (Task 10): there is none yet. The reason goes to the check row and the audit
// event only, never to the transfer or its history, which the customer's RLS can read (rule 12).
import { AppError } from '@nexus/core';
import type { TenantContext, Transaction } from '@nexus/db';
import { decideHold } from '../compliance';
import { advanceTransfer } from './advance';

export async function releaseHold(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
  reason: string,
): Promise<void> {
  // First: it checks the actor and the reason, and locks the screening match being decided.
  const why = await decideHold(trx, ctx, transferId, reason);
  const moved = await advanceTransfer(trx, ctx, transferId, 'release', 'READY_FOR_FX', undefined, {
    auditReason: why,
  });
  if (!moved) throw new AppError('INVALID_STATE_TRANSITION');
}
