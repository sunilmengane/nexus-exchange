// story: C2-01, C2-02 · 09 §3 · 07 §5 · rules 4, 11 · A new customer record for a sign-up, inside the
// sign-up's withTenant() transaction (SYSTEM): REGISTERED, a CUS- or BUS- reference, the residence
// country, the marketing choice (separate from the terms, 04a C2-01 AC1) and the ACTIVE link to the
// account (P1-01: every customer route needs it). An individual starts at tier T0 (06 §6.1); a
// business has no tier until KYB (09: kyc_tier BUSINESS or null). The signing-up person is a business's
// OWNER (02 BIZ_OWNER).
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';

export interface RegisterCustomerInput {
  readonly accountId: string;
  readonly type: 'INDIVIDUAL' | 'BUSINESS';
  readonly residenceCountry: string;
  readonly marketingConsent: boolean;
}

export async function registerCustomer(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  input: RegisterCustomerInput,
): Promise<{ customerId: string; customerRef: string }> {
  const business = input.type === 'BUSINESS';
  const { rows: refs } = await sql<{ ref: string }>`
    select ${business ? sql`customer.next_business_ref()` : sql`customer.next_customer_ref()`} as ref`.execute(
    trx,
  );
  const customerRef = refs[0]?.ref ?? '';
  const consent = JSON.stringify({ granted: input.marketingConsent, at: new Date().toISOString() });
  const { rows } = await sql<{ id: string }>`
    insert into customer.customer
      (tenant_id, type, status, customer_ref, kyc_tier, residence_country, marketing_consent, created_by)
    values (${ctx.tenantId}::uuid, ${input.type}, 'REGISTERED', ${customerRef},
            ${business ? null : 'T0'}, ${input.residenceCountry}, ${consent}::jsonb,
            ${input.accountId}::uuid)
    returning id`.execute(trx);
  const customerId = rows[0]?.id ?? '';
  await sql`
    insert into customer.customer_user (customer_id, user_id, tenant_id, biz_role, status)
    values (${customerId}::uuid, ${input.accountId}::uuid, ${ctx.tenantId}::uuid,
            ${business ? 'OWNER' : null}, 'ACTIVE')`.execute(trx);
  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action: 'customer.register',
    targetType: 'customer',
    targetId: customerId,
    after: {
      type: input.type,
      status: 'REGISTERED',
      residenceCountry: input.residenceCountry,
      marketingConsent: input.marketingConsent,
    },
  });
  return { customerId, customerRef };
}
