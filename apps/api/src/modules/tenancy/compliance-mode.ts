// story: T3-03 · 02 §4.2 · 09 §1 (tenancy.tenant.compliance_mode) · Whether the caller's tenant does
// its own first-line compliance review (FIRST_LINE) or only sees statuses (STATUS_ONLY, the
// default). Inside the caller's withTenant() transaction: RLS shows only their own tenant's row, and the
// `where` repeats that as a second guard.
import { sql, type Transaction } from '@nexus/db';

export type ComplianceMode = 'FIRST_LINE' | 'STATUS_ONLY';

export async function tenantComplianceMode(trx: Transaction<unknown>): Promise<ComplianceMode> {
  const { rows } = await sql<{ compliance_mode: ComplianceMode }>`
    select compliance_mode from tenancy.tenant where id = app.tenant_id()`.execute(trx);
  return rows[0]?.compliance_mode === 'FIRST_LINE' ? 'FIRST_LINE' : 'STATUS_ONLY';
}
