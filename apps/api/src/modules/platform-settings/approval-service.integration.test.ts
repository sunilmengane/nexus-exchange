// story: P21-03 · BR-AP-01 · BR-AP-02 · rules 3, 10, 11 · The approval service on the local stack
// (app_platform pool inside withPlatform): request → approve/reject/withdraw → applied, each with
// its outbox and audit event; self-approval, missing permission, stale version and expiry refused.
import { randomUUID } from 'node:crypto';
import { AppError } from '@nexus/core';
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { withPlatform } from '@nexus/db/platform';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createApprovalService,
  createPlatformSettingsLoader,
  createSettingsService,
  type ApprovalActor,
  type ApprovalDb,
  type ApprovalService,
  type SettingsDb,
} from './index';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const ALICE: ApprovalActor = {
  accountId: 'a3100000-0000-4000-8000-00000000000a',
  permissions: new Set(['platform.settings.manage', 'platform.settings.approve']),
};
const BOB: ApprovalActor = {
  accountId: 'b3100000-0000-4000-8000-00000000000b',
  permissions: new Set(['platform.settings.manage', 'platform.settings.approve']),
};
const VIEWER: ApprovalActor = {
  accountId: 'c3100000-0000-4000-8000-00000000000c',
  permissions: new Set(['platform.dashboard.read']),
};
const META = { requestId: 'req-p21-03', ip: null, userAgent: null };

let admin: Kysely<unknown>;
let platform: Kysely<ApprovalDb & SettingsDb>;
let approvals: ApprovalService;
let run: string;

const inPlatform = <T>(actor: ApprovalActor, fn: (trx: never) => Promise<T>) =>
  withPlatform(platform, { actorType: 'PLATFORM_STAFF', actorId: actor.accountId }, (trx) =>
    fn(trx as never),
  );

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return 'NO_ERROR';
}

const newRequest = (target: string) => ({
  kind: 'SETTING_CHANGE' as const,
  targetType: 'setting',
  targetId: `${target}-${run}`,
  payload: { from: 15, to: 30 },
  reason: 'Longer lock for slow banks',
});

async function events(id: string) {
  const outbox = await sql<{ event_type: string }>`
    select event_type from jobs.outbox_event where aggregate_id = ${id} order by created_at`.execute(
    admin,
  );
  const audit = await sql<{ action: string; actor_id: string; reason: string | null }>`
    select action, actor_id, reason from audit.audit_event
    where target_type = 'approval_request' and target_id = ${id} order by at`.execute(admin);
  return { outbox: outbox.rows.map((r) => r.event_type), audit: audit.rows };
}

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  platform = createDatabase<ApprovalDb & SettingsDb>({
    connectionString: env('DATABASE_URL_PLATFORM'),
    max: 2,
  });
});

beforeEach(() => {
  run = randomUUID().slice(0, 8);
  const settings = createSettingsService({
    load: createPlatformSettingsLoader(platform as unknown as Kysely<SettingsDb>),
  });
  approvals = createApprovalService({ settings });
});

afterAll(async () => {
  await sql`update platform.setting set value = '72' where key = 'platform.approval_ttl_hours'`.execute(
    admin,
  );
  await admin?.destroy();
  await platform?.destroy();
});

describe('ApprovalService', () => {
  it('request: pending for 72 h, with history, outbox and audit events', async () => {
    const created = await inPlatform(ALICE, (trx) =>
      approvals.request(trx, ALICE, META, newRequest('limits.lock')),
    );
    expect(created).toMatchObject({ status: 'PENDING_APPROVAL', requestedBy: ALICE.accountId });
    const hours = (created.expiresAt.getTime() - created.requestedAt.getTime()) / 3_600_000;
    expect(Math.round(hours)).toBe(72);
    const { outbox, audit } = await events(created.id);
    expect(outbox).toEqual(['approval.requested']);
    expect(audit).toEqual([
      {
        action: 'approval.requested',
        actor_id: ALICE.accountId,
        reason: 'Longer lock for slow banks',
      },
    ]);
  });

  it('BR-AP-02: the expiry comes from platform.approval_ttl_hours', async () => {
    await sql`update platform.setting set value = '1' where key = 'platform.approval_ttl_hours'`.execute(
      admin,
    );
    try {
      const created = await inPlatform(ALICE, (trx) =>
        approvals.request(trx, ALICE, META, newRequest('limits.cap')),
      );
      const hours = (created.expiresAt.getTime() - created.requestedAt.getTime()) / 3_600_000;
      expect(Math.round(hours)).toBe(1);
    } finally {
      await sql`update platform.setting set value = '72' where key = 'platform.approval_ttl_hours'`.execute(
        admin,
      );
    }
  });

  it('needs the propose permission, a reason, and one open request per target', async () => {
    expect(
      await code(
        inPlatform(VIEWER, (trx) => approvals.request(trx, VIEWER, META, newRequest('a'))),
      ),
    ).toBe('FORBIDDEN');
    expect(
      await code(
        inPlatform(ALICE, (trx) =>
          approvals.request(trx, ALICE, META, { ...newRequest('b'), reason: '   ' }),
        ),
      ),
    ).toBe('VALIDATION_FAILED');
    await inPlatform(ALICE, (trx) => approvals.request(trx, ALICE, META, newRequest('c')));
    expect(
      await code(inPlatform(BOB, (trx) => approvals.request(trx, BOB, META, newRequest('c')))),
    ).toBe('APPROVAL_ALREADY_OPEN');
  });

  it('checks the target, payload and schedule before the database does', async () => {
    const bad = (over: object) =>
      code(
        inPlatform(ALICE, (trx) =>
          approvals.request(trx, ALICE, META, { ...newRequest('bad'), ...over }),
        ),
      );
    expect(await bad({ targetType: 'Setting' })).toBe('VALIDATION_FAILED');
    expect(await bad({ targetId: 'x'.repeat(201) })).toBe('VALIDATION_FAILED');
    expect(await bad({ payload: { big: 'x'.repeat(17_000) } })).toBe('VALIDATION_FAILED');
    expect(await bad({ scheduledFor: new Date(Date.now() - 60_000) })).toBe('VALIDATION_FAILED');
  });

  it('BR-AP-02: an overdue request does not block a new one for its target', async () => {
    await sql`
      insert into platform.approval_request
        (kind, target_type, target_id, reason, requested_by, requested_at, expires_at)
      values ('SETTING_CHANGE', 'setting', ${`overdue-${run}`}, 'old', ${ALICE.accountId},
              now() - interval '73 hours', now() - interval '1 minute')`.execute(admin);
    const created = await inPlatform(BOB, (trx) =>
      approvals.request(trx, BOB, META, newRequest('overdue')),
    );
    expect(created.status).toBe('PENDING_APPROVAL');
  });

  it('BR-AP-01: nobody approves their own request', async () => {
    const created = await inPlatform(ALICE, (trx) =>
      approvals.request(trx, ALICE, META, newRequest('self')),
    );
    expect(
      await code(
        inPlatform(ALICE, (trx) =>
          approvals.approve(trx, ALICE, META, { id: created.id, version: 0, note: 'mine' }),
        ),
      ),
    ).toBe('SELF_APPROVAL_FORBIDDEN');
  });

  it('approve needs the approve permission, a note and the current version', async () => {
    const created = await inPlatform(ALICE, (trx) =>
      approvals.request(trx, ALICE, META, newRequest('checks')),
    );
    const approve = (actor: ApprovalActor, version: number, note: string) =>
      code(
        inPlatform(actor, (trx) =>
          approvals.approve(trx, actor, META, { id: created.id, version, note }),
        ),
      );
    expect(await approve(VIEWER, 0, 'ok')).toBe('FORBIDDEN');
    expect(await approve(BOB, 0, '')).toBe('VALIDATION_FAILED');
    expect(await approve(BOB, 5, 'ok')).toBe('CONFLICT_VERSION');
  });

  it('approve → applied, each step with its outbox and audit event', async () => {
    const created = await inPlatform(ALICE, (trx) =>
      approvals.request(trx, ALICE, META, newRequest('happy')),
    );
    const approved = await inPlatform(BOB, (trx) =>
      approvals.approve(trx, BOB, META, { id: created.id, version: 0, note: 'Agreed with ops' }),
    );
    expect(approved).toMatchObject({
      status: 'APPROVED',
      decidedBy: BOB.accountId,
      decisionNote: 'Agreed with ops',
      version: 1,
    });
    const applied = await withPlatform(platform, { actorType: 'SYSTEM', actorId: null }, (trx) =>
      approvals.markApplied(trx as never, { actorType: 'SYSTEM', actorId: null }, META, {
        id: created.id,
        version: 1,
      }),
    );
    expect(applied.status).toBe('APPLIED');
    expect(applied.appliedAt).toBeInstanceOf(Date);
    const { outbox, audit } = await events(created.id);
    expect(outbox).toEqual(['approval.requested', 'approval.approved', 'approval.applied']);
    expect(audit.map((a) => a.action)).toEqual([
      'approval.requested',
      'approval.approved',
      'approval.applied',
    ]);
    expect(audit[1]).toMatchObject({ actor_id: BOB.accountId, reason: 'Agreed with ops' });
  });

  it('reject needs a note; a rejected request is final', async () => {
    const created = await inPlatform(ALICE, (trx) =>
      approvals.request(trx, ALICE, META, newRequest('reject')),
    );
    const rejected = await inPlatform(BOB, (trx) =>
      approvals.reject(trx, BOB, META, { id: created.id, version: 0, note: 'Too long' }),
    );
    expect(rejected.status).toBe('REJECTED');
    expect(
      await code(
        inPlatform(BOB, (trx) =>
          approvals.approve(trx, BOB, META, {
            id: created.id,
            version: 1,
            note: 'changed my mind',
          }),
        ),
      ),
    ).toBe('INVALID_STATE_TRANSITION');
  });

  it('only the requester can withdraw', async () => {
    const created = await inPlatform(ALICE, (trx) =>
      approvals.request(trx, ALICE, META, newRequest('withdraw')),
    );
    expect(
      await code(
        inPlatform(BOB, (trx) =>
          approvals.withdraw(trx, BOB, META, { id: created.id, version: 0 }),
        ),
      ),
    ).toBe('FORBIDDEN');
    const withdrawn = await inPlatform(ALICE, (trx) =>
      approvals.withdraw(trx, ALICE, META, { id: created.id, version: 0 }),
    );
    expect(withdrawn.status).toBe('WITHDRAWN');
    // The target is free again for a new request.
    await inPlatform(ALICE, (trx) => approvals.request(trx, ALICE, META, newRequest('withdraw')));
  });

  it('BR-AP-02: an expired request cannot be approved', async () => {
    const id = randomUUID();
    await sql`
      insert into platform.approval_request
        (id, kind, target_type, target_id, reason, requested_by, requested_at, expires_at)
      values (${id}, 'SETTING_CHANGE', 'setting', ${`expired-${run}`}, 'old', ${ALICE.accountId},
              now() - interval '73 hours', now() - interval '1 hour')`.execute(admin);
    expect(
      await code(
        inPlatform(BOB, (trx) =>
          approvals.approve(trx, BOB, META, { id, version: 0, note: 'late' }),
        ),
      ),
    ).toBe('INVALID_STATE_TRANSITION');
  });

  it('an unknown request is NOT_FOUND', async () => {
    expect(
      await code(
        inPlatform(BOB, (trx) =>
          approvals.approve(trx, BOB, META, { id: randomUUID(), version: 0, note: 'x' }),
        ),
      ),
    ).toBe('NOT_FOUND');
  });
});
