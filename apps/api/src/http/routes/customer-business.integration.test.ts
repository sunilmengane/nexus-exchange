// story: C4-01, C4-02, C4-10, C4-13 · 11 §3 · rules 4, 11, 12 · Business onboarding routes end to end
// against the local database: registry search (mock), starting an application as the new business
// (RLS), people from the registry with names encrypted, a verified applicant reused (BR-KYB-09), the
// application read only through the person's own link, answers, and the personal session unchanged.
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import { mockCompanyRegistry } from '../../modules/integrations';
import { ensureTenantDataKey, envKeyProvider, tenantKeyring } from '../../security';
import { databaseActorResolver } from '../auth';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT = 'a8000000-0000-4000-8000-00000000000a';
// [auth user, account, customer | null, actor type]
const PEOPLE = {
  tunde: [
    'e8000000-0000-4000-8000-000000000001',
    'f8000000-0000-4000-8000-000000000001',
    'c8000000-0000-4000-8000-000000000001',
    'CUSTOMER',
  ],
  kemi: [
    'e8000000-0000-4000-8000-000000000002',
    'f8000000-0000-4000-8000-000000000002',
    'c8000000-0000-4000-8000-000000000002',
    'CUSTOMER',
  ],
  staff: [
    'e8000000-0000-4000-8000-000000000003',
    'f8000000-0000-4000-8000-000000000003',
    null,
    'TENANT_STAFF',
  ],
} as const;

const provider = envKeyProvider(randomBytes(32).toString('base64'));
let admin: Kysely<unknown>;
let db: Kysely<unknown>;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country)
            values (${TENANT}, 'it-kyb-a', 'IT', 'IT', 'GB')`.execute(admin);
  await admin.transaction().execute((trx) => ensureTenantDataKey(trx, provider, TENANT));
  let ref = 98001;
  for (const [authUser, account, customer, actorType] of Object.values(PEOPLE)) {
    const email = `${account}@test.invalid`;
    await sql`insert into auth.users (id, email) values (${authUser}, ${email})`.execute(admin);
    await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci)
              values (${account}, ${authUser}, ${actorType}, ${TENANT}, ${email})`.execute(admin);
    if (customer) {
      await sql`insert into customer.customer (id, tenant_id, type, status, customer_ref, kyc_tier)
                values (${customer}, ${TENANT}, 'INDIVIDUAL', 'ACTIVE', ${`CUS-${ref++}`}, 'T2')`.execute(
        admin,
      );
      await sql`insert into customer.customer_user (customer_id, user_id, tenant_id)
                values (${customer}, ${account}, ${TENANT})`.execute(admin);
    } else {
      await sql`insert into identity.staff_role_assignment (user_id, role_id)
                select ${account}, id from identity.role where code = 'TENANT_ADMIN' and tenant_id is null`.execute(
        admin,
      );
    }
  }
  app = createApp({
    customer: {
      db,
      keyring: tenantKeyring(provider),
      registry: mockCompanyRegistry(),
      auth: {
        verifyToken: async (token) => ({ authUserId: token.split('.')[1] ?? '', aal: 'aal2' }),
        resolveActor: databaseActorResolver(db),
      },
    },
  });
});

afterAll(async () => {
  await sql`delete from audit.audit_event where tenant_id = ${TENANT}`
    .execute(admin)
    .catch(() => undefined);
  await sql`delete from jobs.outbox_event where tenant_id = ${TENANT}`.execute(admin);
  for (const table of [
    'customer.business_staff_note',
    'customer.business_application_history',
    'customer.business_application',
    'customer.business_party',
    'customer.business',
    'customer.customer_user',
    'customer.customer',
  ]) {
    await sql`delete from ${sql.table(table)} where tenant_id = ${TENANT}`.execute(admin);
  }
  await sql`delete from identity.staff_role_assignment where user_id::text like 'f8000000-%'`.execute(
    admin,
  );
  await sql`delete from identity.user_account where tenant_id = ${TENANT}`.execute(admin);
  await sql`delete from auth.users where id::text like 'e8000000-%'`.execute(admin);
  await sql`delete from platform.tenant_data_key where tenant_id = ${TENANT}`.execute(admin);
  await sql`delete from tenancy.tenant where id = ${TENANT}`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

const call = (who: string | null, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: {
      ...(who ? { authorization: `Bearer x.${who}.y` } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

let businessId = '';

describe('business onboarding (C4-01, C4-10)', () => {
  it('401 without a token, 403 for staff', async () => {
    expect((await call(null, 'GET', '/v1/customer/businesses')).status).toBe(401);
    expect((await call(PEOPLE.staff[0], 'GET', '/v1/customer/businesses')).status).toBe(403);
  });

  it('finds a company in the registry', async () => {
    const res = await call(PEOPLE.tunde[0], 'POST', '/v1/customer/business/registry-search', {
      country: 'GB',
      query: 'adebayo',
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { registrationNumber: string }[] }).data).toEqual([
      expect.objectContaining({ registrationNumber: '12873456' }),
    ]);
  });

  it('refuses a dissolved company and an unsupported company type (BR-KYB-06)', async () => {
    const dissolved = await call(PEOPLE.tunde[0], 'POST', '/v1/customer/business', {
      country: 'GB',
      registrationNumber: '09999999',
      applicantOfficerRef: null,
    });
    expect(dissolved.status).toBe(422);
    expect(await dissolved.json()).toMatchObject({
      code: 'BUSINESS_NOT_ELIGIBLE',
      fields: [{ path: 'company', code: 'COMPANY_NOT_ACTIVE' }],
    });
    const plc = await call(PEOPLE.tunde[0], 'POST', '/v1/customer/business', {
      country: 'GB',
      registrationNumber: 'SC777777',
      applicantOfficerRef: null,
    });
    expect(((await plc.json()) as { fields: unknown }).fields).toEqual([
      { path: 'company', code: 'COMPANY_TYPE_NOT_SUPPORTED' },
    ]);
  });

  it('starts an application with the people from the registry; the verified applicant is reused', async () => {
    const res = await call(PEOPLE.tunde[0], 'POST', '/v1/customer/business', {
      country: 'GB',
      registrationNumber: '12873456',
      applicantOfficerRef: 'off-tunde',
    });
    expect(res.status).toBe(201);
    businessId = ((await res.json()) as { businessId: string }).businessId;

    const view = await call(PEOPLE.tunde[0], 'GET', `/v1/me/business/${businessId}/application`);
    expect(view.status).toBe(200);
    const body = (await view.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      customerStatus: { label: 'draft', editable: true },
      company: { legalName: 'ADEBAYO FOODS LTD', registrationNumber: '12873456' },
      applicantIsDirector: true,
      peopleProgress: { required: 2, verified: 1 },
    });
    expect(body.people).toEqual([
      expect.objectContaining({
        name: 'Tunde Adebayo',
        isApplicant: true,
        verification: 'VERIFIED',
      }),
      expect.objectContaining({ name: 'Funmi Adebayo', ownershipPct: '25.00', mustVerify: true }),
    ]);
    expect(JSON.stringify(body)).not.toMatch(/DRAFT|PENDING_REVIEW/);

    const { rows } = await sql<{ first_name: string }>`
      select first_name from customer.business_party where business_customer_id = ${businessId}`.execute(
      admin,
    );
    expect(rows.every((r) => r.first_name.startsWith('enc:v1:'))).toBe(true);
  });

  it('the person keeps their personal session, and lists the business', async () => {
    const { rows } = await sql<{ customer_id: string }>`
      select customer_id from identity.resolve_actor(${PEOPLE.tunde[0]})`.execute(admin);
    expect(rows[0]?.customer_id).toBe(PEOPLE.tunde[2]);
    const res = await call(PEOPLE.tunde[0], 'GET', '/v1/customer/businesses');
    expect(((await res.json()) as { data: unknown[] }).data).toEqual([
      expect.objectContaining({
        businessId,
        bizRole: 'OWNER',
        applicationStatus: expect.objectContaining({ label: 'draft' }),
      }),
    ]);
  });

  it('a second application for the same company is refused', async () => {
    const res = await call(PEOPLE.kemi[0], 'POST', '/v1/customer/business', {
      country: 'GB',
      registrationNumber: '12873456',
      applicantOfficerRef: null,
    });
    expect(res.status).toBe(409);
  });

  it('nobody else reads or changes the application (404, not 403)', async () => {
    expect(
      (await call(PEOPLE.kemi[0], 'GET', `/v1/me/business/${businessId}/application`)).status,
    ).toBe(404);
    expect(
      (
        await call(PEOPLE.kemi[0], 'PUT', `/v1/me/business/${businessId}/details`, {
          tradingName: null,
          website: null,
          monthlyVolumeBand: 'UP_TO_10K',
          purpose: 'OTHER',
        })
      ).status,
    ).toBe(404);
  });

  it('the owner saves the B01 answers', async () => {
    const res = await call(PEOPLE.tunde[0], 'PUT', `/v1/me/business/${businessId}/details`, {
      tradingName: null,
      website: 'adebayofoods.example',
      monthlyVolumeBand: 'FROM_40K_TO_60K',
      purpose: 'PAYING_SUPPLIERS',
    });
    expect(res.status).toBe(204);
    const view = await call(PEOPLE.tunde[0], 'GET', `/v1/me/business/${businessId}/application`);
    expect(((await view.json()) as { answers: unknown }).answers).toEqual({
      tradingName: null,
      website: 'adebayofoods.example',
      monthlyVolumeBand: 'FROM_40K_TO_60K',
      purpose: 'PAYING_SUPPLIERS',
    });
  });

  it('a non-director officer ref is refused', async () => {
    const res = await call(PEOPLE.kemi[0], 'POST', '/v1/customer/business', {
      country: 'GB',
      registrationNumber: 'OC401234',
      applicantOfficerRef: 'psc-kemi',
    });
    expect(res.status).toBe(400);
  });
});
