// story: P8-01, P4-04 · 07 §1.2 (ON_HOLD -release-> READY_FOR_FX) · BR-TR-25 · rules 3, 12 · Releases
// a held transfer inside the caller's transaction. WHO may release (permission CF-08, approval) is
// decided by the route that calls this. The reason goes to the check row and the audit event only,
// never to the transfer or its history, which the customer's RLS can read (rule 12).
// Two holds are released here: a screening hold (ON_HOLD, the state machine moves it on), and a
// corrected recipient that screened as a match while the transfer waits at FX_BOOKED (OQ-88 n): its
// check is decided and the worker is asked to pay; nothing moves the transfer.
import { AppError, type TransferStatus } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { recordAudit, type AuditDb } from '../audit';
import { decideHold } from '../compliance';
import { advanceTransfer } from './advance';
import { correctedRecipient } from './corrected-recipient';

export async function releaseHold(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
  reason: string,
): Promise<void> {
  const { rows } = await sql<{ status: TransferStatus }>`
    select status from transfer.transfer
    where id = ${transferId}::uuid and tenant_id = ${ctx.tenantId}::uuid for update`.execute(trx);
  if (rows[0]?.status === 'FX_BOOKED') {
    const corrected = await correctedRecipient(trx, ctx.tenantId, transferId);
    if (!corrected) throw new AppError('INVALID_STATE_TRANSITION');
    // Checks the actor and the reason, and decides that recipient's newest check.
    const why = await decideHold(trx, ctx, transferId, reason, corrected);
    await sql`
      insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
      values (${ctx.tenantId}, 'transfer', ${transferId}, 'transfer.payout_retry_requested',
              ${JSON.stringify({ transferId })}::jsonb)`.execute(trx);
    await recordAudit(
      trx as Transaction<AuditDb>,
      ctx,
      { requestId: 'transfer.release', ip: null, userAgent: null },
      { action: 'transfer.release', targetType: 'transfer', targetId: transferId, reason: why },
    );
    return;
  }
  // First: it checks the actor and the reason, and locks the screening match being decided.
  const why = await decideHold(trx, ctx, transferId, reason);
  const moved = await advanceTransfer(trx, ctx, transferId, 'release', 'READY_FOR_FX', undefined, {
    auditReason: why,
  });
  if (!moved) throw new AppError('INVALID_STATE_TRANSITION');
}
