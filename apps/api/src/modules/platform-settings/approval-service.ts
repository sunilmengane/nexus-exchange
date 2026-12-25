// story: P21-03 · BR-AP-01 · BR-AP-02 · D-21 · rules 3, 10, 11 · The one two-person approval
// service (maker-checker) for settings, KYB, integrations and refunds. Every call runs inside the
// caller's withPlatform() transaction, so the request, its outbox event, its audit event and the
// caller's own change commit or roll back together. The service checks what the caller may do
// (permission per kind, never your own request, unexpired, version) and the database checks it
// again (platform.approval_request constraints and guard trigger): self-approval is impossible
// even if a check here were removed.
import {
  APPROVAL_REQUESTED_EVENT,
  AppError,
  approvalTransition,
  type ApprovalStatus,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import type { PlatformContext } from '@nexus/db/platform';
import { recordAudit, recordPlatformAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import type { SettingsService } from './settings-service';

/**
 * Who may ask for and who may approve each kind (02 §5, BR-AP-01). Each story adds its kind here:
 * KYB (T11), integrations (S15, BR-INT-01) and refunds (BR-RF-08) arrive with their stories.
 */
export const APPROVAL_KINDS = {
  SETTING_CHANGE: {
    proposePermission: 'platform.settings.manage',
    approvePermission: 'platform.settings.approve',
  },
  // BR-RF-08 / 02 §5: a tenant's staff ask, platform staff with platform.transfer.action decide.
  REFUND: {
    proposePermission: 'tenant.transfer.action',
    approvePermission: 'platform.transfer.action',
  },
  // BR-TR-24 / 07 §1.2 (partnerSaysNotFound): a tenant's staff ask for a new payout attempt for a
  // payout the partner says it never had; platform staff decide, never the same person.
  PAYOUT_NOT_FOUND: {
    proposePermission: 'tenant.transfer.action',
    approvePermission: 'platform.transfer.action',
  },
} as const satisfies Record<string, { proposePermission: string; approvePermission: string }>;

export type ApprovalKind = keyof typeof APPROVAL_KINDS;

/** The signed-in platform staff member acting (from the verified token, never the body). */
export interface ApprovalActor {
  readonly accountId: string;
  readonly permissions: ReadonlySet<string>;
}

export interface ApprovalRequest {
  readonly id: string;
  readonly kind: ApprovalKind;
  readonly targetType: string;
  readonly targetId: string;
  readonly payload: unknown;
  readonly reason: string;
  readonly requestedBy: string;
  readonly requestedAt: Date;
  readonly expiresAt: Date;
  readonly scheduledFor: Date | null;
  readonly status: ApprovalStatus;
  readonly decidedBy: string | null;
  readonly decidedAt: Date | null;
  readonly decisionNote: string | null;
  readonly appliedAt: Date | null;
  readonly version: number;
}

export interface NewApprovalRequest {
  readonly kind: ApprovalKind;
  readonly targetType: string;
  readonly targetId: string;
  /** What is asked for, e.g. { from, to }. Never secrets (rule 11). */
  readonly payload: Record<string, unknown>;
  readonly reason: string;
  readonly scheduledFor?: Date;
  /**
   * A tenant-scoped request (refunds), made by the tenant's own staff inside withTenant(): the row
   * carries the tenant, and the audit and outbox events are the tenant's. Without it the request is
   * platform-wide and runs in withPlatform().
   */
  readonly tenant?: TenantContext;
}

/** Which request, at which version (optimistic locking: CONFLICT_VERSION if it moved on). */
export interface ApprovalRef {
  readonly id: string;
  readonly version: number;
}

/** Kysely shape of what this service writes besides its own table (outbox, audit). */
export type ApprovalDb = AuditDb;

export interface ApprovalService {
  request(
    trx: Transaction<ApprovalDb>,
    actor: ApprovalActor,
    meta: AuditRequestMeta,
    input: NewApprovalRequest,
  ): Promise<ApprovalRequest>;
  approve(
    trx: Transaction<ApprovalDb>,
    actor: ApprovalActor,
    meta: AuditRequestMeta,
    ref: ApprovalRef & { readonly note: string },
  ): Promise<ApprovalRequest>;
  reject(
    trx: Transaction<ApprovalDb>,
    actor: ApprovalActor,
    meta: AuditRequestMeta,
    ref: ApprovalRef & { readonly note: string },
  ): Promise<ApprovalRequest>;
  /** BR-AP-02: only the requester, while pending or approved-but-not-applied. */
  withdraw(
    trx: Transaction<ApprovalDb>,
    actor: ApprovalActor,
    meta: AuditRequestMeta,
    ref: ApprovalRef,
  ): Promise<ApprovalRequest>;
  /**
   * Called by the owning module after it carried out an approved change, in the same trx. No
   * permission check: the module decides when to apply (a staff action, or a SYSTEM job for a
   * scheduled change, BR-AP-02).
   */
  markApplied(
    trx: Transaction<ApprovalDb>,
    ctx: PlatformContext,
    meta: AuditRequestMeta,
    ref: ApprovalRef,
  ): Promise<ApprovalRequest>;
  /**
   * The owning module found that an approved request no longer applies (what it was for has moved
   * on): APPROVED -> WITHDRAWN, by the module's own context, so a later request for the same target
   * can be filed. The module records why in its own audit event, in the same trx.
   */
  lapse(
    trx: Transaction<ApprovalDb>,
    ctx: PlatformContext,
    meta: AuditRequestMeta,
    ref: ApprovalRef,
  ): Promise<ApprovalRequest>;
  get(trx: Transaction<ApprovalDb>, id: string): Promise<ApprovalRequest | null>;
}

/** Whether a request of this kind for this target is open (pending, or approved and not applied). */
export async function approvalOpen<DB>(
  trx: Transaction<DB>,
  tenantId: string | null,
  kind: ApprovalKind,
  target: { readonly type: string; readonly id: string },
): Promise<boolean> {
  const { rows } = await sql`
    select 1 from platform.approval_request
    where tenant_id is not distinct from ${tenantId}::uuid and kind = ${kind}
      and target_type = ${target.type} and target_id = ${target.id}
      and status in ('PENDING_APPROVAL', 'APPROVED')`.execute(trx);
  return rows.length > 0;
}

const TEXT_MAX = 1000;
const TARGET_TYPE = /^[a-z][a-z0-9_]{0,59}$/;
const PAYLOAD_MAX_BYTES = 16_384;

interface Row {
  id: string;
  tenant_id: string | null;
  kind: ApprovalKind;
  target_type: string;
  target_id: string;
  payload: unknown;
  reason: string;
  requested_by: string;
  requested_at: Date;
  expires_at: Date;
  scheduled_for: Date | null;
  status: ApprovalStatus;
  decided_by: string | null;
  decided_at: Date | null;
  decision_note: string | null;
  applied_at: Date | null;
  version: number;
  expired: boolean;
}

const COLUMNS = sql`id, tenant_id, kind, target_type, target_id, payload, reason, requested_by, requested_at,
  expires_at, scheduled_for, status, decided_by, decided_at, decision_note, applied_at, version,
  (expires_at <= now()) as expired`;

function toRequest(row: Row): ApprovalRequest {
  return {
    id: row.id,
    kind: row.kind,
    targetType: row.target_type,
    targetId: row.target_id,
    payload: row.payload,
    reason: row.reason,
    requestedBy: row.requested_by,
    requestedAt: row.requested_at,
    expiresAt: row.expires_at,
    scheduledFor: row.scheduled_for,
    status: row.status,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    decisionNote: row.decision_note,
    appliedAt: row.applied_at,
    version: row.version,
  };
}

function text(value: string, field: string): string {
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > TEXT_MAX) {
    throw new AppError('VALIDATION_FAILED', {
      fields: [{ path: field, code: trimmed.length < 1 ? 'REQUIRED' : 'TOO_LONG' }],
    });
  }
  return trimmed;
}

function invalid(path: string, code: string): AppError {
  return new AppError('VALIDATION_FAILED', { fields: [{ path, code }] });
}

/** The registered kind of a stored request; an unregistered kind can be decided by nobody. */
function kindOf(row: Pick<Row, 'kind'>) {
  if (!Object.hasOwn(APPROVAL_KINDS, row.kind)) throw new AppError('FORBIDDEN');
  return APPROVAL_KINDS[row.kind];
}

function requirePermission(actor: ApprovalActor, permission: string): void {
  if (!actor.permissions.has(permission)) throw new AppError('FORBIDDEN');
}

const platformCtx = (actor: ApprovalActor): PlatformContext => ({
  actorType: 'PLATFORM_STAFF',
  actorId: actor.accountId,
});

export function createApprovalService({
  settings,
}: {
  readonly settings: SettingsService;
}): ApprovalService {
  async function load(trx: Transaction<ApprovalDb>, id: string): Promise<Row | null> {
    const { rows } = await sql<Row>`
      select ${COLUMNS} from platform.approval_request where id = ${id}`.execute(trx);
    return rows[0] ?? null;
  }

  async function outbox(
    trx: Transaction<ApprovalDb>,
    row: Pick<Row, 'id' | 'tenant_id' | 'kind' | 'target_type' | 'target_id'>,
    event: string,
  ): Promise<void> {
    await sql`
      insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
      values (${row.tenant_id}, 'approval_request', ${row.id}, ${event},
              ${JSON.stringify({ kind: row.kind, targetType: row.target_type, targetId: row.target_id })}::jsonb)
    `.execute(trx);
  }

  /** Moves a request along the state machine, with its outbox and audit events. */
  async function move(
    trx: Transaction<ApprovalDb>,
    ctx: PlatformContext,
    meta: AuditRequestMeta,
    ref: ApprovalRef,
    to: ApprovalStatus,
    check: (row: Row) => void,
    decision?: { note: string },
  ): Promise<ApprovalRequest> {
    const row = await load(trx, ref.id);
    if (!row) throw new AppError('NOT_FOUND');
    if (row.version !== ref.version) throw new AppError('CONFLICT_VERSION');
    check(row);
    const transition = approvalTransition(row.status, to);
    if (to === 'APPROVED' || to === 'REJECTED') {
      if (row.expired) throw new AppError('INVALID_STATE_TRANSITION', { detail: 'expired' });
    }
    const { rows } = await sql<Row>`
      update platform.approval_request
         set status = ${to},
             decided_by = ${decision ? ctx.actorId : sql`decided_by`},
             decided_at = ${decision ? sql`now()` : sql`decided_at`},
             decision_note = ${decision ? decision.note : sql`decision_note`},
             applied_at = ${to === 'APPLIED' ? sql`now()` : sql`applied_at`},
             version = version + 1
       where id = ${ref.id} and version = ${ref.version}
      returning ${COLUMNS}`.execute(trx);
    const updated = rows[0];
    if (!updated) throw new AppError('CONFLICT_VERSION');
    await outbox(trx, updated, transition.event);
    const event = {
      action: `approval.${to.toLowerCase()}`,
      targetType: 'approval_request',
      targetId: updated.id,
      before: { status: row.status },
      after: { status: updated.status },
      ...(decision ? { reason: decision.note } : {}),
    };
    // A tenant's request is audited in the tenant's log, whoever decides it.
    if (updated.tenant_id) {
      await recordAudit(trx, { ...ctx, tenantId: updated.tenant_id }, meta, event);
    } else {
      await recordPlatformAudit(trx, ctx, meta, event);
    }
    return toRequest(updated);
  }

  const decide =
    (to: 'APPROVED' | 'REJECTED') =>
    async (
      trx: Transaction<ApprovalDb>,
      actor: ApprovalActor,
      meta: AuditRequestMeta,
      ref: ApprovalRef & { readonly note: string },
    ) => {
      const note = text(ref.note, 'note');
      return move(
        trx,
        platformCtx(actor),
        meta,
        ref,
        to,
        (row) => {
          requirePermission(actor, kindOf(row).approvePermission);
          // BR-AP-01: checked here for a clear error; the database refuses it regardless.
          if (row.requested_by === actor.accountId) throw new AppError('SELF_APPROVAL_FORBIDDEN');
        },
        { note },
      );
    };

  return {
    async request(trx, actor, meta, input) {
      if (!Object.hasOwn(APPROVAL_KINDS, input.kind)) throw invalid('kind', 'UNKNOWN');
      requirePermission(actor, APPROVAL_KINDS[input.kind].proposePermission);
      const reason = text(input.reason, 'reason');
      if (!TARGET_TYPE.test(input.targetType)) throw invalid('targetType', 'INVALID');
      if (input.targetId.length < 1 || input.targetId.length > 200) {
        throw invalid('targetId', 'INVALID');
      }
      const payload = JSON.stringify(input.payload);
      if (Buffer.byteLength(payload) > PAYLOAD_MAX_BYTES) throw invalid('payload', 'TOO_LONG');
      if (input.scheduledFor && input.scheduledFor.getTime() <= Date.now()) {
        throw invalid('scheduledFor', 'IN_THE_PAST');
      }
      // BR-AP-02: an overdue request must not block this target until the next cron sweep (only the
      // platform may run the sweep; a tenant's request waits for the 15-minute cron).
      if (!input.tenant) await sql`select platform.expire_approval_requests()`.execute(trx);
      const ttlHours = await settings.get('platform.approval_ttl_hours');
      const { rows } = await sql<Row>`
        insert into platform.approval_request
          (tenant_id, kind, target_type, target_id, payload, reason, requested_by, expires_at,
           scheduled_for)
        values (${input.tenant?.tenantId ?? null}, ${input.kind}, ${input.targetType}, ${input.targetId},
                ${payload}::jsonb, ${reason}, ${actor.accountId},
                now() + make_interval(hours => ${ttlHours}), ${input.scheduledFor ?? null})
        on conflict (tenant_id, kind, target_type, target_id)
          where status in ('PENDING_APPROVAL', 'APPROVED') do nothing
        returning ${COLUMNS}`.execute(trx);
      const created = rows[0];
      // One open request per target: a second one waits until the first is decided.
      if (!created) throw new AppError('APPROVAL_ALREADY_OPEN');
      await outbox(trx, created, APPROVAL_REQUESTED_EVENT);
      const requested = {
        action: 'approval.requested',
        targetType: 'approval_request',
        targetId: created.id,
        after: { kind: created.kind, targetType: created.target_type, targetId: created.target_id },
        reason,
      };
      if (input.tenant) await recordAudit(trx, input.tenant, meta, requested);
      else await recordPlatformAudit(trx, platformCtx(actor), meta, requested);
      return toRequest(created);
    },

    approve: decide('APPROVED'),
    reject: decide('REJECTED'),

    withdraw(trx, actor, meta, ref) {
      return move(trx, platformCtx(actor), meta, ref, 'WITHDRAWN', (row) => {
        if (row.requested_by !== actor.accountId) throw new AppError('FORBIDDEN');
      });
    },

    markApplied(trx, ctx, meta, ref) {
      return move(trx, ctx, meta, ref, 'APPLIED', (row) => {
        if (row.scheduled_for && row.scheduled_for.getTime() > Date.now()) {
          throw new AppError('INVALID_STATE_TRANSITION', { detail: 'scheduled for later' });
        }
      });
    },

    lapse(trx, ctx, meta, ref) {
      return move(trx, ctx, meta, ref, 'WITHDRAWN', (row) => {
        if (row.status !== 'APPROVED') throw new AppError('INVALID_STATE_TRANSITION');
      });
    },

    async get(trx, id) {
      const row = await load(trx, id);
      return row ? toRequest(row) : null;
    },
  };
}
