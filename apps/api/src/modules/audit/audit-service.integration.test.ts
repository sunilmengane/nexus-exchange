// story: P16-01 · 13 §6 · rules 4, 11 · recordAudit against the local stack through the pooler as
// app_user inside withTenant() (environment as in packages/db integration tests).
import { createDatabase, sql, withTenant, type Kysely, type TenantContext } from '@nexus/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InvalidAuditEventError, recordAudit, type AuditDb } from './index';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT_A = 'a2000000-0000-4000-8000-00000000000a';
const TENANT_B = 'b2000000-0000-4000-8000-00000000000b';
const STAFF: TenantContext = {
  tenantId: TENANT_A,
  actorType: 'TENANT_STAFF',
  actorId: 'c3000000-0000-4000-8000-00000000000c',
};
const META = { requestId: 'req-audit-0001', ip: '203.0.113.7', userAgent: 'vitest' };

interface ReadDb {
  'audit.audit_event': {
    tenant_id: string | null;
    action: string;
    target_id: string | null;
    before: unknown;
    after: unknown;
    reason: string | null;
    ip: string | null;
    request_id: string | null;
    hash: string | null;
  };
}

let db: Kysely<AuditDb>;
/** postgres over the direct connection: reads across tenants and runs the sealer (test only). */
let admin: Kysely<ReadDb>;
// The audit log is append-only: every test uses its own target ids and reads only those.
const run = `it-${Date.now().toString(36)}`;

beforeAll(() => {
  db = createDatabase<AuditDb>({ connectionString: env('DATABASE_URL'), max: 2 });
  admin = createDatabase<ReadDb>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
});

afterAll(async () => {
  await db?.destroy();
  await admin?.destroy();
});

const eventsFor = (targetId: string) =>
  admin.selectFrom('audit.audit_event').selectAll().where('target_id', '=', targetId).execute();

describe('recordAudit (P16-01)', () => {
  it('writes the event in the same transaction, with request metadata and redacted state', async () => {
    const target = `${run}-freeze`;
    await withTenant(db, STAFF, (trx) =>
      recordAudit(trx, STAFF, META, {
        action: 'customer.freeze',
        targetType: 'customer',
        targetId: target,
        before: { status: 'ACTIVE', email: 'tunde@mail.co.uk' },
        after: { status: 'FROZEN', email: 'tunde@mail.co.uk' },
        reason: 'Customer asked us to freeze the account',
      }),
    );
    const [event] = await eventsFor(target);
    expect(event).toMatchObject({
      tenant_id: TENANT_A,
      action: 'customer.freeze',
      before: { status: 'ACTIVE', email: '[REDACTED]' },
      after: { status: 'FROZEN', email: '[REDACTED]' },
      reason: 'Customer asked us to freeze the account',
      ip: '203.0.113.7',
      request_id: 'req-audit-0001',
    });
  });

  it('rolls back with the change it describes', async () => {
    const target = `${run}-rollback`;
    await expect(
      withTenant(db, STAFF, async (trx) => {
        await recordAudit(trx, STAFF, META, {
          action: 'customer.freeze',
          targetType: 'customer',
          targetId: target,
        });
        throw new Error('the change failed');
      }),
    ).rejects.toThrow('the change failed');
    expect(await eventsFor(target)).toEqual([]);
  });

  it('rule 4: an event for another tenant is refused (RLS with check)', async () => {
    const target = `${run}-cross`;
    await expect(
      withTenant(db, STAFF, (trx) =>
        recordAudit(trx, { ...STAFF, tenantId: TENANT_B }, META, {
          action: 'customer.freeze',
          targetType: 'customer',
          targetId: target,
        }),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    expect(await eventsFor(target)).toEqual([]);
  });

  it('rejects an action that is not a dotted lower-case verb', async () => {
    await expect(
      withTenant(db, STAFF, (trx) =>
        recordAudit(trx, STAFF, META, { action: 'Freeze', targetType: 'customer' }),
      ),
    ).rejects.toBeInstanceOf(InvalidAuditEventError);
  });

  it('the sealing job chains it and the chain verifies', async () => {
    const target = `${run}-sealed`;
    await withTenant(db, STAFF, (trx) =>
      recordAudit(trx, STAFF, META, {
        action: 'document.view',
        targetType: 'document',
        targetId: target,
        reason: 'KYC',
      }),
    );
    await sql`select audit.seal_pending()`.execute(admin);
    const [event] = await eventsFor(target);
    expect(event?.hash).toMatch(/^[0-9a-f]{64}$/);
    const problems = await sql<{
      problem: string;
    }>`select problem from audit.verify_chain()`.execute(admin);
    expect(problems.rows).toEqual([]);
  });
});
