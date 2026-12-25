// story: P8-01, P8-03, P4-04 · 07 §1.2 (ON_HOLD -release-> READY_FOR_FX) · BR-TR-25 · rules 3, 12 ·
// Releases a held transfer inside the caller's transaction. The reason goes to the case, the check
// row and the audit events only, never to the transfer or its history, which the customer's RLS can
// read (rule 12). Two holds are released here:
// - a screening hold (ON_HOLD), through the transfer's case (decideCase). WHO may release is
//   decided there (CF-08): the tenant's first line where it does its own review, or the MLRO;
// - a corrected recipient that screened as a match while the transfer waits at FX_BOOKED (OQ-88 n):
//   it has no case, and a potential match is the MLRO's alone to clear (EC-CO-06), so only platform
//   staff with the MLRO permission. Its check is decided and the worker is asked to pay; nothing
//   moves the transfer.
import { AppError, type TransferStatus } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';
import { recordAudit, type AuditDb } from '../audit';
import { MLRO_PERMISSION, decideHold, lockOpenCaseOf, poolOf } from '../compliance';
import { correctedRecipient } from './corrected-recipient';
import { decideCase, type CaseActor } from './decide-case';

export async function releaseHold(
  trx: Transaction<unknown>,
  ctx: CaseActor,
  transferId: string,
  reason: string,
): Promise<void> {
  // Only staff decide: refused before the case is read.
  if (!ctx.actorId || (ctx.actorType !== 'TENANT_STAFF' && ctx.actorType !== 'PLATFORM_STAFF')) {
    throw new AppError('FORBIDDEN');
  }
  const { rows } = await sql<{ status: TransferStatus }>`
    select status from transfer.transfer
    where id = ${transferId}::uuid and tenant_id = ${ctx.tenantId}::uuid for update`.execute(trx);
  if (rows[0]?.status === 'FX_BOOKED') {
    if (ctx.actorType !== 'PLATFORM_STAFF' || !ctx.permissions.has(MLRO_PERMISSION)) {
      throw new AppError('FORBIDDEN');
    }
    const corrected = await correctedRecipient(trx, ctx.tenantId, transferId);
    if (!corrected) throw new AppError('INVALID_STATE_TRANSITION');
    // Checks the reason, and decides that recipient's newest check.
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
  // A hold without an open case cannot be released: there is nobody to answer to.
  const c = await lockOpenCaseOf(trx, ctx.tenantId, transferId, poolOf(ctx));
  if (!c) throw new AppError('INVALID_STATE_TRANSITION');
  await decideCase(trx, ctx, c.id, 'RELEASE', reason);
}
