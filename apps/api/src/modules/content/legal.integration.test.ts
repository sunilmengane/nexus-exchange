// story: C2-01 · 04a C2-01 AC1 (accept T&Cs + privacy, versioned record) · 09 §13 content.legal_document,
// content.acceptance · rule 4 · Which legal documents a tenant's customers accept, and the record of it.
import { randomUUID } from 'node:crypto';
import { AppError } from '@nexus/core';
import { createDatabase, sql, withTenant, type Kysely, type TenantContext } from '@nexus/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { currentLegal, recordAcceptance } from './legal';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT_A = randomUUID();
const TENANT_B = randomUUID();
const ACCOUNT = randomUUID();
const AUTH_USER = randomUUID();
const OWN_TERMS = randomUUID();
const FUTURE_TERMS = randomUUID();
const B_PRIVACY = randomUUID();
const system = (tenantId: string): TenantContext => ({
  tenantId,
  actorType: 'SYSTEM',
  actorId: null,
});

let admin: Kysely<unknown>;
let db: Kysely<unknown>;

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'resolved';
  } catch (e) {
    return e instanceof AppError ? e.code : String(e);
  }
};

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<unknown>({ connectionString: env('DATABASE_URL'), max: 2 });
  await sql`insert into tenancy.tenant (id, slug, legal_name, brand_name, country) values
            (${TENANT_A}, ${`it-legal-${TENANT_A.slice(0, 8)}`}, 'A', 'A', 'GB'),
            (${TENANT_B}, ${`it-legal-${TENANT_B.slice(0, 8)}`}, 'B', 'B', 'GB')`.execute(admin);
  await sql`insert into auth.users (id, email) values (${AUTH_USER}, 'legal-it@mail.test')`.execute(
    admin,
  );
  await sql`insert into identity.user_account (id, auth_user_id, actor_type, tenant_id, email_ci, status)
            values (${ACCOUNT}, ${AUTH_USER}, 'CUSTOMER', ${TENANT_A}, 'legal-it@mail.test', 'INVITED')`.execute(
    admin,
  );
  // Tenant A has its own terms (v7, in force) and a newer version that is not in force yet; tenant B
  // has its own privacy notice.
  await sql`insert into content.legal_document (id, tenant_id, type, version, body_md, effective_from)
            values (${OWN_TERMS}, ${TENANT_A}, 'TERMS', 7, '# A terms', now() - interval '1 day'),
                   (${FUTURE_TERMS}, ${TENANT_A}, 'TERMS', 8, '# A terms v8', now() + interval '30 days'),
                   (${B_PRIVACY}, ${TENANT_B}, 'PRIVACY', 3, '# B privacy', now() - interval '1 day')`.execute(
    admin,
  );
});

afterAll(async () => {
  await sql`delete from content.acceptance where tenant_id in (${TENANT_A}, ${TENANT_B})`.execute(
    admin,
  );
  await sql`delete from content.legal_document where tenant_id in (${TENANT_A}, ${TENANT_B})`.execute(
    admin,
  );
  await sql`delete from identity.user_account where id = ${ACCOUNT}`.execute(admin);
  await sql`delete from auth.users where id = ${AUTH_USER}`.execute(admin);
  await sql`delete from tenancy.tenant where id in (${TENANT_A}, ${TENANT_B})`.execute(admin);
  await Promise.all([admin?.destroy(), db?.destroy()]);
});

describe('legal documents (C2-01)', () => {
  it("a tenant's own version in force wins over the platform one", async () => {
    const legal = await withTenant(db, system(TENANT_A), (trx) => currentLegal(trx, TENANT_A));
    expect(legal.terms).toMatchObject({ id: OWN_TERMS, type: 'TERMS', version: 7 });
    // No privacy notice of its own: the platform's applies.
    expect(legal.privacy).toMatchObject({ type: 'PRIVACY', tenantId: null });
  });

  it("without its own documents a tenant gets the platform's, never another tenant's", async () => {
    const platform = await withTenant(db, system(TENANT_A), (trx) => currentLegal(trx, TENANT_A));
    const b = await withTenant(db, system(TENANT_B), (trx) => currentLegal(trx, TENANT_B));
    expect(b.privacy.id).toBe(B_PRIVACY);
    expect(b.terms).toMatchObject({ type: 'TERMS', tenantId: null });
    expect(platform.privacy.id).not.toBe(B_PRIVACY);
  });

  it('acceptance records the exact legal document versions', async () => {
    const ctx = system(TENANT_A);
    const legal = await withTenant(db, ctx, (trx) => currentLegal(trx, TENANT_A));
    await withTenant(db, ctx, (trx) =>
      recordAcceptance(trx, ctx, ACCOUNT, [legal.terms.id, legal.privacy.id], '203.0.113.9'),
    );
    const { rows } = await sql<{ type: string; version: number; ip: string; tenant_id: string }>`
      select d.type, d.version, host(a.ip) as ip, a.tenant_id from content.acceptance a
      join content.legal_document d on d.id = a.legal_document_id
      where a.user_id = ${ACCOUNT} order by d.type`.execute(admin);
    expect(rows).toEqual([
      { type: 'PRIVACY', version: legal.privacy.version, ip: '203.0.113.9', tenant_id: TENANT_A },
      { type: 'TERMS', version: 7, ip: '203.0.113.9', tenant_id: TENANT_A },
    ]);
  });

  it('accepting the same version again changes nothing', async () => {
    const ctx = system(TENANT_A);
    await withTenant(db, ctx, (trx) => recordAcceptance(trx, ctx, ACCOUNT, [OWN_TERMS], null));
    const { rows } = await sql<{ n: number }>`
      select count(*)::int as n from content.acceptance
      where user_id = ${ACCOUNT} and legal_document_id = ${OWN_TERMS}`.execute(admin);
    expect(rows[0]?.n).toBe(1);
  });

  it("another tenant's document or an unknown id cannot be accepted", async () => {
    const ctx = system(TENANT_A);
    expect(
      await codeOf(
        withTenant(db, ctx, (trx) => recordAcceptance(trx, ctx, ACCOUNT, [B_PRIVACY], null)),
      ),
    ).toBe('VALIDATION_FAILED');
    expect(
      await codeOf(
        withTenant(db, ctx, (trx) => recordAcceptance(trx, ctx, ACCOUNT, [randomUUID()], null)),
      ),
    ).toBe('VALIDATION_FAILED');
  });

  it('a version not yet in force cannot be accepted', async () => {
    const ctx = system(TENANT_A);
    expect(
      await codeOf(
        withTenant(db, ctx, (trx) => recordAcceptance(trx, ctx, ACCOUNT, [FUTURE_TERMS], null)),
      ),
    ).toBe('VALIDATION_FAILED');
  });
});
