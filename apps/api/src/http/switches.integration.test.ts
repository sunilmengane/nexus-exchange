// story: P21-02 · BR-ST-01 · rule 4 · The switch resolver against the local stack: platform
// settings on the app_platform pool, tenant switches on the app_user pool inside withTenant(), so
// tenant B's switches never affect tenant A (isolation, A/B).
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ALL_ENTITLED,
  createPlatformSettingsLoader,
  createSettingsService,
  createSwitchResolver,
  type SettingsDb,
  type SwitchResolver,
} from '../modules/platform-settings';
import {
  TENANT_FEATURE_CACHE_TTL_MS,
  createTenantFeatureReader,
  type TenantFeatureDb,
} from '../modules/tenancy';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

const TENANT_A = 'a2100000-0000-4000-8000-00000000000a';
const TENANT_B = 'b2100000-0000-4000-8000-00000000000b';

/** postgres over the direct connection: test setup only (it bypasses RLS). */
let admin: Kysely<unknown>;
let platform: Kysely<SettingsDb>;
let app: Kysely<TenantFeatureDb>;
let resolver: SwitchResolver;
let bust: () => void;

const cleanUp = async () => {
  await sql`delete from tenancy.tenant_feature where tenant_id in (${TENANT_A}, ${TENANT_B})`.execute(
    admin,
  );
  await sql`delete from tenancy.tenant where id in (${TENANT_A}, ${TENANT_B})`.execute(admin);
  await sql`update platform.setting set value = 'true' where key = 'modules.send'`.execute(admin);
};

beforeAll(async () => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  platform = createDatabase<SettingsDb>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
  app = createDatabase<TenantFeatureDb>({ connectionString: env('DATABASE_URL'), max: 2 });
});

beforeEach(async () => {
  await cleanUp();
  // A fresh resolver per test: no platform or tenant values cached from an earlier test.
  const settings = createSettingsService({ load: createPlatformSettingsLoader(platform) });
  bust = () => settings.bust();
  resolver = createSwitchResolver({
    settings,
    entitlements: ALL_ENTITLED,
    tenantSwitches: createTenantFeatureReader(app),
  });
  await sql`
    insert into tenancy.tenant (id, slug, legal_name, brand_name, country, status) values
      (${TENANT_A}, 'p21-02-a', 'P21 A Ltd', 'P21 A', 'GB', 'LIVE'),
      (${TENANT_B}, 'p21-02-b', 'P21 B Ltd', 'P21 B', 'GB', 'LIVE')`.execute(admin);
});

afterAll(async () => {
  await cleanUp();
  await admin?.destroy();
  await platform?.destroy();
  await app?.destroy();
});

describe('SwitchResolver on the local stack', () => {
  it('a tenant switch-off applies to that tenant only (A/B isolation)', async () => {
    await sql`insert into tenancy.tenant_feature (tenant_id, feature_key, enabled)
              values (${TENANT_B}, 'modules.wallet', false)`.execute(admin);
    expect(await resolver.resolve('modules.wallet', TENANT_B)).toEqual({
      enabled: false,
      disabledBy: 'TENANT',
    });
    expect(await resolver.resolve('modules.wallet', TENANT_A)).toEqual({ enabled: true });
  });

  it('BR-ST-01: the platform kill switch beats a tenant On', async () => {
    await sql`insert into tenancy.tenant_feature (tenant_id, feature_key, enabled)
              values (${TENANT_A}, 'modules.send', true)`.execute(admin);
    // Restored in finally (and in cleanUp), so an interrupted run never leaves sending switched off.
    await sql`update platform.setting set value = 'false' where key = 'modules.send'`.execute(
      admin,
    );
    try {
      bust();
      expect(await resolver.resolve('modules.send', TENANT_A)).toEqual({
        enabled: false,
        disabledBy: 'PLATFORM',
      });
    } finally {
      await sql`update platform.setting set value = 'true' where key = 'modules.send'`.execute(
        admin,
      );
    }
  });

  it('tenant switches are cached for 30 s per instance (BR-ST-03)', async () => {
    let clock = 0;
    const read = createTenantFeatureReader(app, { now: () => clock });
    expect((await read(TENANT_A)).get('modules.biz')).toBeUndefined();
    await sql`insert into tenancy.tenant_feature (tenant_id, feature_key, enabled)
              values (${TENANT_A}, 'modules.biz', false)`.execute(admin);
    clock += TENANT_FEATURE_CACHE_TTL_MS - 1;
    expect((await read(TENANT_A)).get('modules.biz')).toBeUndefined();
    clock += 1;
    expect((await read(TENANT_A)).get('modules.biz')).toBe(false);
  });

  it('BR-ST-08: a seeded Off module stays off even for a tenant that has it on', async () => {
    await sql`insert into tenancy.tenant_feature (tenant_id, feature_key, enabled)
              values (${TENANT_A}, 'modules.assistant', true)`.execute(admin);
    expect(await resolver.resolve('modules.assistant', TENANT_A)).toEqual({
      enabled: false,
      disabledBy: 'PLATFORM',
    });
  });
});
