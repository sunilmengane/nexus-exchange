// story: P16-01 · 13 §6 · CLAUDE.md rule 11 ("audit event on every write and sensitive read")
// Records an audit event inside the caller's own withTenant() transaction, so the event commits or
// rolls back together with the change it describes: there is never a change without its event, or
// an event for a change that did not happen. before/after are redacted here (rule 11); time, id and
// the hash chain are set by the database (the API has no grant for them).
import { redactForAudit } from '@nexus/core';
import type { TenantContext, Transaction } from '@nexus/db';
import type { PlatformContext } from '@nexus/db/platform';

/** Kysely shape of the columns the API may write (column grants in the audit migration). */
export interface AuditDb {
  'audit.audit_event': {
    tenant_id: string | null;
    actor_type: string;
    actor_id: string | null;
    impersonated_by: string | null;
    action: string;
    target_type: string;
    target_id: string | null;
    before: string | null;
    after: string | null;
    reason: string | null;
    ip: string | null;
    user_agent: string | null;
    request_id: string | null;
  };
}

export interface AuditEvent {
  /** Dotted lower-case verb: "customer.freeze", "document.view", "setting.change". */
  readonly action: string;
  readonly targetType: string;
  readonly targetId?: string;
  /** State before and after; redacted before storage. Leave out for reads. */
  readonly before?: unknown;
  readonly after?: unknown;
  /** Required by some actions (document view, reveal, freeze, setting change). */
  readonly reason?: string;
  /** Platform staff behind a read-only impersonation session. */
  readonly impersonatedBy?: string;
}

/** Where the request came from (RequestContext). */
export interface AuditRequestMeta {
  readonly requestId: string;
  readonly ip: string | null;
  readonly userAgent: string | null;
}

const ACTION = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const TARGET_TYPE = /^[a-z][a-z0-9_]*$/;

export class InvalidAuditEventError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidAuditEventError';
  }
}

const json = (value: unknown) =>
  value === undefined ? null : JSON.stringify(redactForAudit(value));

/**
 * Writes one audit event in `trx`, which must be the withTenant() transaction for `ctx`: RLS only
 * accepts events for that transaction's tenant.
 */
export async function recordAudit<DB extends AuditDb>(
  trx: Transaction<DB>,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  event: AuditEvent,
): Promise<void> {
  await insertAudit(trx, ctx.tenantId, ctx, meta, event);
}

/**
 * P21-03 · Writes one platform-wide audit event (tenant_id NULL) in `trx`, which must be a
 * withPlatform() transaction: only app_platform may write platform events (audit RLS).
 */
export async function recordPlatformAudit<DB extends AuditDb>(
  trx: Transaction<DB>,
  ctx: PlatformContext,
  meta: AuditRequestMeta,
  event: AuditEvent,
): Promise<void> {
  await insertAudit(trx, null, ctx, meta, event);
}

async function insertAudit<DB extends AuditDb>(
  trx: Transaction<DB>,
  tenantId: string | null,
  ctx: { readonly actorType: string; readonly actorId: string | null },
  meta: AuditRequestMeta,
  event: AuditEvent,
): Promise<void> {
  if (!ACTION.test(event.action) || event.action.length > 100) {
    throw new InvalidAuditEventError(
      `action must be a dotted lower-case verb, got "${event.action}"`,
    );
  }
  if (!TARGET_TYPE.test(event.targetType) || event.targetType.length > 60) {
    throw new InvalidAuditEventError('targetType must be a lower-case word');
  }
  // Kysely's generics cannot narrow DB to AuditDb's table here; the column names are checked by
  // AuditDb and the values by the database's own constraints.
  const db = trx as unknown as Transaction<AuditDb>;
  await db
    .insertInto('audit.audit_event')
    .values({
      tenant_id: tenantId,
      actor_type: ctx.actorType,
      actor_id: ctx.actorId,
      impersonated_by: event.impersonatedBy ?? null,
      action: event.action,
      target_type: event.targetType,
      target_id: event.targetId ?? null,
      before: json(event.before),
      after: json(event.after),
      reason: event.reason ?? null,
      ip: meta.ip,
      user_agent: meta.userAgent,
      request_id: meta.requestId,
    })
    .execute();
}
