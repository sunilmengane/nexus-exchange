// story: P8-03 · 02 §4.3 · Whether a platform staff account is active and holds a permission: used
// to check who a case may be assigned to. Runs on the platform pool (the caller's transaction).
import { sql, type Transaction } from '@nexus/db';

export async function platformStaffHolds(
  trx: Transaction<unknown>,
  accountId: string,
  permission: string,
): Promise<boolean> {
  const { rows } = await sql`
    select 1
    from identity.user_account u
    join identity.staff_role_assignment a on a.user_id = u.id
    join identity.role_permission rp on rp.role_id = a.role_id
    where u.id = ${accountId}::uuid and u.actor_type = 'PLATFORM_STAFF' and u.status = 'ACTIVE'
      and rp.permission_code = ${permission}
    limit 1`.execute(trx);
  return rows.length > 0;
}
