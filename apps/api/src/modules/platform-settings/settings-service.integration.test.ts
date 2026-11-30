// story: P21-01 · 25 · BR-ST-03 · rule 10 · The settings service against the local registry, on the
// app_platform pool through the pooler like production.
import { SETTING_TYPES } from '@nexus/core';
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSettingsService } from './settings-service';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

let admin: Kysely<unknown>;
let platformDb: Kysely<unknown>;

beforeAll(() => {
  admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  platformDb = createDatabase<unknown>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
});

afterAll(async () => {
  await sql`update platform.setting set value = default_value where key = 'limits.card_declines_block'`.execute(
    admin,
  );
  await Promise.all([admin?.destroy(), platformDb?.destroy()]);
});

describe('settings service (P21-01)', () => {
  it('knows exactly the keys and types of the registry (no drift between code and 25)', async () => {
    const { rows } = await sql<{ key: string; type: string }>`
      select key, type from platform.setting order by key`.execute(admin);
    expect(Object.fromEntries(rows.map((r) => [r.key, r.type]))).toEqual(SETTING_TYPES);
  });

  it('returns typed values', async () => {
    const settings = createSettingsService(platformDb);
    expect(await settings.get('security.pwd')).toBe(12);
    expect(await settings.get('security.cust2fa')).toBe('REQUIRED');
    expect(await settings.get('modules.send')).toBe(true);
    expect(await settings.get('limits.max')).toEqual({ minor: 2_500_000n, currency: 'GBP' });
  });

  it('BR-ST-03: a change is used once the 30-second cache has expired, not before', async () => {
    let clock = 1_000_000;
    const settings = createSettingsService(platformDb, { now: () => clock });
    expect(await settings.get('limits.card_declines_block')).toBe(3);

    await sql`update platform.setting set value = '4' where key = 'limits.card_declines_block'`.execute(
      admin,
    );
    clock += 29_000;
    expect(await settings.get('limits.card_declines_block')).toBe(3);
    clock += 1_000;
    expect(await settings.get('limits.card_declines_block')).toBe(4);
  });
});
