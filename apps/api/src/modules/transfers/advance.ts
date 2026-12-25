// story: P4-01 · rule 3 · 07 §0-§1 · The one way a transfer moves after it was created: lock the
// row, check the move against the state machine, update with the version check (the database guard
// refuses anything else and writes the history), then the outbox event and the audit event, all in
// the caller's transaction. The money has arrived (funds_received_at) when funds settle, also into
// REQUOTE_REQUIRED, or fall short (AWAITING_TOP_UP): it is in the ledger (P-01) and the customer's refund of it depends on this (P6-04).
// Returns null when the current state does not allow the move, so a
// consumer that sees an old event again does nothing (rule 6).
import {
  AppError,
  canTransitionTransfer,
  transferTransition,
  type TransferEvent,
  type TransferStatus,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { recordAudit, recordPlatformAudit, type AuditDb } from '../audit';

export interface TransferPatch {
  readonly paymentIntentId?: string;
  /** recipientCorrected only (BR-TR-25): the new recipient version the transfer pins. */
  readonly recipientVersionId?: string;
  /** requoteAccepted only (BR-TR-12): the new quote snapshot, its receive amount and rate. */
  readonly requote?: {
    readonly quoteId: string;
    readonly receiveMinor: bigint;
    readonly customerRate: string;
  };
  /** A reason for the audit event only: never stored on the transfer or its history (rule 12). */
  readonly auditReason?: string;
  /**
   * 'platform': the audit event goes to the platform log (tenant NULL, the tenant named in it), not
   * the tenant's. For the MLRO's moves (reject, freeze, unfreeze): a tenant's audit trail must not
   * show them (rule 12).
   */
  readonly auditLog?: 'platform';
}

export async function advanceTransfer(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  transferId: string,
  event: TransferEvent,
  to: TransferStatus,
  reason?: string,
  patch: TransferPatch = {},
): Promise<{ from: TransferStatus; to: TransferStatus } | null> {
  // The tenant filter matters: workers run as app_platform, which sees every tenant.
  const { rows } = await sql<{ ref: string; status: TransferStatus; version: number }>`
    select ref, status, version from transfer.transfer
    where id = ${transferId}::uuid and tenant_id = ${ctx.tenantId}::uuid for update`.execute(trx);
  const t = rows[0];
  if (!t || !canTransitionTransfer(t.status, event, to)) return null;
  const move = transferTransition(t.status, event, to);

  const updated = await sql`
    update transfer.transfer set status = ${move.to}, last_event = ${move.event},
      version = version + 1, status_reason = ${reason ?? null},
      payment_intent_id = coalesce(${patch.paymentIntentId ?? null}::uuid, payment_intent_id),
      quote_id = coalesce(${patch.requote?.quoteId ?? null}::uuid, quote_id),
      receive_minor = coalesce(${patch.requote?.receiveMinor.toString() ?? null}::bigint, receive_minor),
      customer_rate = coalesce(${patch.requote?.customerRate ?? null}::numeric, customer_rate),
      recipient_version_id = coalesce(${patch.recipientVersionId ?? null}::uuid, recipient_version_id),
      funds_received_at = case when ${move.to} = 'FUNDS_RECEIVED' or ${move.event} in ('fundsSettled', 'fundsShort')
        then coalesce(funds_received_at, now()) else funds_received_at end,
      fx_booked_at = case when ${move.to} = 'FX_BOOKED'
        then coalesce(fx_booked_at, now()) else fx_booked_at end,
      completed_at = case when ${move.to} = 'COMPLETED'
        then coalesce(completed_at, now()) else completed_at end
    where id = ${transferId}::uuid and version = ${t.version} returning id`.execute(trx);
  if (updated.rows.length === 0) throw new AppError('CONFLICT_VERSION');

  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${ctx.tenantId}, 'transfer', ${transferId}, ${move.outboxEvent},
            ${JSON.stringify({ transferId, ref: t.ref, from: t.status, to: move.to })}::jsonb)`.execute(
    trx,
  );
  const auditReason = patch.auditReason ?? reason;
  const meta = { requestId: 'transfer.advance', ip: null, userAgent: null };
  const audit = {
    action: move.outboxEvent,
    targetType: 'transfer',
    targetId: transferId,
    before: { status: t.status },
    ...(auditReason === undefined ? {} : { reason: auditReason }),
  };
  if (
    patch.auditLog === 'platform' &&
    (ctx.actorType === 'PLATFORM_STAFF' || ctx.actorType === 'SYSTEM')
  ) {
    await recordPlatformAudit(
      trx as Transaction<AuditDb>,
      { actorType: ctx.actorType, actorId: ctx.actorId },
      meta,
      { ...audit, after: { status: move.to, tenantId: ctx.tenantId } },
    );
  } else {
    await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
      ...audit,
      after: { status: move.to },
    });
  }
  return { from: t.status, to: move.to };
}
