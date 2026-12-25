// story: P13-01, P13-02 · I-5 · The recon routes get their own deps from createApp (`platformRecon`),
// so another platform route group's deps (e.g. compliance, also on /v1/platform) can never take
// their place in a merge, and a signed-in finance user is not refused as if nothing was configured.
import type { Kysely } from '@nexus/db';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../app';
import type { AuthDeps } from '../auth';

const FINANCE: AuthDeps = {
  verifyToken: async () => ({ authUserId: 'auth-user', aal: 'aal2' }),
  resolveActor: async () => ({
    accountId: '00000000-0000-4000-8000-0000000000f1',
    actorType: 'PLATFORM_STAFF',
    tenantId: null,
    status: 'ACTIVE',
    permissions: ['platform.treasury.read'],
    customerId: null,
  }),
};

/** A pool that answers the list without a database: the transaction hands back an empty page. */
const platformDb = {
  transaction: () => ({ execute: async () => ({ data: [], nextCursor: null }) }),
} as unknown as Kysely<unknown>;

const breaks = (app: ReturnType<typeof createApp>) =>
  app.request('/v1/platform/recon/breaks', { headers: { authorization: 'Bearer a.b.c' } });

describe('I-5 recon route deps', () => {
  it('an authenticated finance request reaches the recon routes (platformRecon)', async () => {
    const res = await breaks(createApp({ platformRecon: { auth: FINANCE, platformDb } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [], nextCursor: null });
  });

  it('without platformRecon the recon routes refuse every request (401)', async () => {
    expect((await breaks(createApp({}))).status).toBe(401);
  });
});
