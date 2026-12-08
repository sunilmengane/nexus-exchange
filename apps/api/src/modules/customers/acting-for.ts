// story: C4-06, C4-10 · 11 §3 (/me/business/{id}) · 09 §0.3 · rules 4, 11 · A person acts for one of
// their businesses only through a customer_user link (customer.business_role). The returned context
// sets app.customer_id to the business, so RLS shows that business's rows and nothing else.
import { AppError } from '@nexus/core';
import { sql, withTenant, type Kysely, type TenantContext } from '@nexus/db';

export type BizRole = 'OWNER' | 'ADMIN' | 'MAKER' | 'APPROVER' | 'VIEWER';

/**
 * The business context for `personal` (a CUSTOMER context), or NOT_FOUND when the account has no link
 * to that business (never FORBIDDEN, so another business's id reveals nothing), FORBIDDEN when its
 * role is not one of `roles`.
 */
export async function actingFor(
  db: Kysely<unknown>,
  personal: TenantContext,
  businessId: string,
  roles: readonly BizRole[],
): Promise<TenantContext> {
  if (personal.actorType !== 'CUSTOMER' || !personal.actorId) throw new AppError('FORBIDDEN');
  const link = await withTenant(db, personal, async (trx) => {
    const { rows } = await sql<{ biz_role: BizRole | null; link_status: string }>`
      select biz_role, link_status from customer.business_role(${personal.actorId}, ${businessId})`.execute(
      trx,
    );
    return rows[0];
  });
  if (!link || link.link_status !== 'ACTIVE') throw new AppError('NOT_FOUND');
  if (!link.biz_role || !roles.includes(link.biz_role)) throw new AppError('FORBIDDEN');
  return { ...personal, customerId: businessId };
}

export interface MyBusiness {
  readonly businessId: string;
  readonly legalName: string;
  readonly bizRole: BizRole | null;
  readonly applicationStatus: string | null;
}

/** GET /v1/customer/businesses: the businesses this person acts for. */
export async function myBusinesses(
  db: Kysely<unknown>,
  personal: TenantContext,
): Promise<MyBusiness[]> {
  return withTenant(db, personal, async (trx) => {
    const { rows } = await sql<{
      business_id: string;
      legal_name: string;
      biz_role: BizRole | null;
      application_status: string | null;
    }>`select * from customer.my_businesses(${personal.actorId})`.execute(trx);
    return rows.map((r) => ({
      businessId: r.business_id,
      legalName: r.legal_name,
      bizRole: r.biz_role,
      applicationStatus: r.application_status,
    }));
  });
}
