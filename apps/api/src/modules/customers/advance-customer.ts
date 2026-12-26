// story: C2-01, C3-01 · rule 3 · 07 §5 · OQ-104 · Moves a customer to a new status through the state
// machine (packages/core customerTransition), in the caller's withTenant() transaction: the version
// must match (optimistic locking), and the history row and the outbox event are written in the same
// transaction. The only place that changes a customer's status.
import {
  AppError,
  customerTransition,
  type CustomerStatus,
  type CustomerTransition,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';

export async function advanceCustomer(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  customerId: string,
  event: CustomerTransition['event'],
  to: CustomerStatus,
  reason: string | null = null,
): Promise<{ version: number }> {
  const { rows } = await sql<{ status: CustomerStatus; version: number }>`
    select status, version from customer.customer where id = ${customerId}::uuid for update`.execute(
    trx,
  );
  const row = rows[0];
  if (!row) throw new AppError('NOT_FOUND');
  const transition = customerTransition(row.status, to);
  // The caller names the event it expects; a different move than it thinks is refused.
  if (transition.event !== event) throw new AppError('INVALID_STATE_TRANSITION');
  const { rows: updated } = await sql<{ version: number }>`
    update customer.customer set status = ${to}, version = version + 1, updated_by = ${ctx.actorId}
    where id = ${customerId}::uuid and version = ${row.version}
    returning version`.execute(trx);
  const version = updated[0]?.version;
  if (version === undefined) throw new AppError('CONFLICT_VERSION');
  await sql`
    insert into customer.customer_status_history
      (tenant_id, customer_id, from_status, to_status, event, actor_type, actor_id, reason)
    values (${ctx.tenantId}::uuid, ${customerId}::uuid, ${transition.from}, ${to}, ${event},
            ${ctx.actorType}, ${ctx.actorId}, ${reason})`.execute(trx);
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${ctx.tenantId}::uuid, 'customer', ${customerId}, ${event},
            ${JSON.stringify({ customerId, from: transition.from, to })}::jsonb)`.execute(trx);
  return { version };
}
