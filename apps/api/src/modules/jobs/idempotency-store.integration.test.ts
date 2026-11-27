// story: P19-03 · BR-TR-04 · 08 §5.4 · rules 4, 5 · Postgres idempotency store against the local
// stack through the pooler as app_user (see packages/db integration tests for the environment).
import { createDatabase, sql, type Kysely, type TenantContext } from '@nexus/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createIdempotencyStore, type IdempotencyDb, type IdempotentRequest } from './index';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT_A = 'a1000000-0000-4000-8000-00000000000a';
const TENANT_B = 'b1000000-0000-4000-8000-00000000000b';
const ALICE = 'c1000000-0000-4000-8000-00000000000c';
const BOB = 'c2000000-0000-4000-8000-00000000000c';

const as = (tenantId: string, actorId = ALICE): TenantContext => ({
  tenantId,
  actorType: 'TENANT_STAFF',
  actorId,
});
const request = (key: string, over: Partial<IdempotentRequest> = {}): IdempotentRequest => ({
  key,
  route: 'POST /v1/tenant/transfers/{id}/actions/{action}',
  requestHash: 'a'.repeat(64),
  ...over,
});

/** postgres over the direct connection: test setup only (it bypasses RLS). */
let admin: Kysely<IdempotencyDb>;
let db: Kysely<IdempotencyDb>;

const cleanUp = () =>
  admin
    .deleteFrom('jobs.idempotency_record')
    .where('tenant_id', 'in', [TENANT_A, TENANT_B])
    .execute();
const expire = (key: string, column: 'locked_until' | 'expires_at') =>
  admin
    .updateTable('jobs.idempotency_record')
    .set({ [column]: sql<Date>`now() - interval '1 second'` })
    .where('key', '=', key)
    .execute();

beforeAll(async () => {
  admin = createDatabase<IdempotencyDb>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  db = createDatabase<IdempotencyDb>({ connectionString: env('DATABASE_URL'), max: 4 });
});

beforeEach(async () => {
  await cleanUp();
});

afterAll(async () => {
  await cleanUp();
  await admin?.destroy();
  await db?.destroy();
});

describe('idempotency store (P19-03, BR-TR-04)', () => {
  const store = () => createIdempotencyStore(db);

  it('claims a new key, then replays the stored response for the same request', async () => {
    const s = store();
    expect(await s.claim(as(TENANT_A), request('key-replay-0001'))).toEqual({ kind: 'claimed' });
    await s.complete(as(TENANT_A), 'key-replay-0001', 201, {
      ref: 'NX-261127-7KQ2MZ',
      items: [1, 2],
    });
    expect(await s.claim(as(TENANT_A), request('key-replay-0001'))).toEqual({
      kind: 'replay',
      status: 201,
      body: { ref: 'NX-261127-7KQ2MZ', items: [1, 2] },
    });
  });

  it('refuses the same key with a different body, route or actor (never replays it)', async () => {
    const s = store();
    await s.claim(as(TENANT_A), request('key-mismatch-01'));
    await s.complete(as(TENANT_A), 'key-mismatch-01', 201, { ref: 'secret-of-alice' });
    expect(
      await s.claim(as(TENANT_A), request('key-mismatch-01', { requestHash: 'b'.repeat(64) })),
    ).toEqual({ kind: 'mismatch' });
    expect(
      await s.claim(as(TENANT_A), request('key-mismatch-01', { route: 'POST /other' })),
    ).toEqual({
      kind: 'mismatch',
    });
    expect(await s.claim(as(TENANT_A, BOB), request('key-mismatch-01'))).toEqual({
      kind: 'mismatch',
    });
  });

  it('says "in progress" while the first request still holds the key', async () => {
    const s = store();
    await s.claim(as(TENANT_A), request('key-progress-1'));
    expect(await s.claim(as(TENANT_A), request('key-progress-1'))).toEqual({ kind: 'in_progress' });
  });

  it('lets a retry take over a claim whose lock ran out (the owner died)', async () => {
    const s = store();
    await s.claim(as(TENANT_A), request('key-stale-0001'));
    await expire('key-stale-0001', 'locked_until');
    expect(await s.claim(as(TENANT_A), request('key-stale-0001'))).toEqual({ kind: 'claimed' });
  });

  it('starts a key over after 24 hours', async () => {
    const s = store();
    await s.claim(as(TENANT_A), request('key-expired-01'));
    await s.complete(as(TENANT_A), 'key-expired-01', 201, { ref: 'old' });
    await expire('key-expired-01', 'expires_at');
    // Even with a different body: the old request no longer counts.
    expect(
      await s.claim(as(TENANT_A), request('key-expired-01', { requestHash: 'c'.repeat(64) })),
    ).toEqual({ kind: 'claimed' });
  });

  it('release frees the key so the same request can run again', async () => {
    const s = store();
    await s.claim(as(TENANT_A), request('key-release-01'));
    await s.release(as(TENANT_A), 'key-release-01');
    expect(await s.claim(as(TENANT_A), request('key-release-01'))).toEqual({ kind: 'claimed' });
  });

  it('rule 4: the same key in two tenants is two independent records', async () => {
    const s = store();
    expect(await s.claim(as(TENANT_A), request('key-shared-0001'))).toEqual({ kind: 'claimed' });
    expect(await s.claim(as(TENANT_B), request('key-shared-0001'))).toEqual({ kind: 'claimed' });
    await s.complete(as(TENANT_A), 'key-shared-0001', 201, { ref: 'A' });
    // Tenant B's completion and release cannot touch tenant A's record, and vice versa.
    await s.release(as(TENANT_B), 'key-shared-0001');
    expect(await s.claim(as(TENANT_A), request('key-shared-0001'))).toEqual({
      kind: 'replay',
      status: 201,
      body: { ref: 'A' },
    });
  });

  it('exactly one of many concurrent requests with the same key gets to run', async () => {
    const s = store();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => s.claim(as(TENANT_A), request('key-race-00001'))),
    );
    expect(results.filter((r) => r.kind === 'claimed')).toHaveLength(1);
    expect(results.filter((r) => r.kind === 'in_progress')).toHaveLength(9);
  });
});
