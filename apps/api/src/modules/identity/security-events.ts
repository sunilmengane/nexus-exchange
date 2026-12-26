// story: C2-05 · BR-AML-16 · rules 4, 10 · Security changes to an account (password, email, phone,
// two-step, a new device) and the anti-ATO window they open: for security.ato_hours after the latest
// change, the customer's transfers are capped at security.ato_limit. Insert-only history in
// identity.security_event, inside the caller's withTenant() transaction. The limits module reads the
// window through atoWindow() (wiring into limitsFor is pending Task 8, OQ-191).
import { AppError, settingDefault } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import type { SettingsService } from '../platform-settings';

export type SecurityChangeKind = 'PASSWORD' | 'EMAIL' | 'PHONE' | 'MFA' | 'DEVICE';

export interface AtoWindow {
  readonly until: Date;
  /** GBP minor units. */
  readonly capMinor: bigint;
}

/**
 * Records one change; the customer is the account's active customer link (null for staff, or for a
 * customer account without an active link). An account that is not in the tenant is an error: the
 * change must never pass without its event (BR-AML-16).
 */
export async function recordSecurityChange(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  accountId: string,
  kind: SecurityChangeKind,
): Promise<void> {
  const result = await sql`
    insert into identity.security_event (tenant_id, account_id, customer_id, kind)
    select ${ctx.tenantId}::uuid, u.id, r.customer_id, ${kind}
    from identity.user_account u
    left join lateral identity.resolve_actor(u.auth_user_id) r on true
    where u.id = ${accountId}::uuid and u.tenant_id = ${ctx.tenantId}::uuid`.execute(trx);
  if (result.numAffectedRows !== 1n) {
    throw new AppError('INTERNAL_ERROR', { detail: 'Security change of an unknown account.' });
  }
}

/** The open anti-ATO window of a customer, or null when there has been no change recently. */
export async function atoWindow(
  trx: Transaction<unknown>,
  tenantId: string,
  customerId: string,
  /** Platform settings (app_user cannot read platform.setting); the registry defaults otherwise. */
  settings?: Pick<SettingsService, 'get'>,
): Promise<AtoWindow | null> {
  const hours = settings
    ? await settings.get('security.ato_hours')
    : settingDefault('security.ato_hours');
  const { rows } = await sql<{ last: Date | null }>`
    select max(created_at) as last from identity.security_event
    where tenant_id = ${tenantId}::uuid and customer_id = ${customerId}::uuid
      and created_at > now() - make_interval(hours => ${hours})`.execute(trx);
  const last = rows[0]?.last;
  if (!last) return null;
  const cap = settings
    ? await settings.get('security.ato_limit')
    : settingDefault('security.ato_limit');
  return { until: new Date(last.getTime() + hours * 3_600_000), capMinor: cap.minor };
}
