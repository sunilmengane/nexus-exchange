// story: P21-01 · 25 §2 · BR-ST-04 · OQ-63 · The typed registry matches the seeded platform.setting
// rows exactly, and the service reads them on the app_platform pool (local stack, after db reset).
import {
  FEATURE_FLAGS,
  SETTINGS,
  SETTING_KEYS,
  TENANT_SWITCH_KEYS,
  toStoredValue,
  type SettingDef,
} from '@nexus/core';
import { createDatabase, sql, type Kysely } from '@nexus/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPlatformSettingsLoader, createSettingsService, type SettingsDb } from './index';

function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is not set (see .env.example); start Supabase locally first`);
  return value;
}

interface SeededRow {
  key: string;
  type: string;
  default_value: unknown;
  min_value: string | null;
  max_value: string | null;
  options: unknown;
  overrides_tenant: boolean;
}

let platform: Kysely<SettingsDb>;
let rows: SeededRow[];

beforeAll(async () => {
  platform = createDatabase<SettingsDb>({ connectionString: env('DATABASE_URL_PLATFORM'), max: 2 });
  const admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
  try {
    const result = await sql<SeededRow>`
      select key, type, default_value, min_value::text, max_value::text, options, overrides_tenant
      from platform.setting order by key`.execute(admin);
    rows = result.rows;
  } finally {
    await admin.destroy();
  }
});

afterAll(async () => {
  await platform?.destroy();
});

const rails = (def: SettingDef) => ({
  min: 'min' in def && def.min !== undefined ? def.min.toString() : null,
  max: 'max' in def && def.max !== undefined ? def.max.toString() : null,
  options: 'options' in def && def.options !== undefined ? [...def.options] : null,
});

describe('registry vs platform.setting seed', () => {
  it('has exactly the same keys', () => {
    expect(rows.map((row) => row.key)).toEqual([...SETTING_KEYS].sort());
  });

  it('has the same type, default, min/max and options for every key', () => {
    for (const row of rows) {
      const key = row.key as keyof typeof SETTINGS;
      const def: SettingDef = SETTINGS[key];
      expect(
        {
          type: row.type,
          default: row.default_value,
          min: row.min_value,
          max: row.max_value,
          options: row.options,
        },
        key,
      ).toEqual({
        type: def.type,
        default: toStoredValue(key, def.default as never),
        ...rails(def),
      });
    }
  });
});

describe('P21-02: tenant switches vs platform.setting', () => {
  it('are exactly the settings that override tenant switches (BR-ST-01)', () => {
    expect(rows.filter((row) => row.overrides_tenant).map((row) => row.key)).toEqual(
      [...TENANT_SWITCH_KEYS].sort(),
    );
  });
});

describe('P2-04: feature flags vs platform.feature_flag seed', () => {
  it('have the same keys, defaults and scopes, and every flag has an owner', async () => {
    const admin = createDatabase<unknown>({ connectionString: env('DATABASE_URL_DIRECT'), max: 1 });
    try {
      const { rows: flags } = await sql<{
        key: string;
        default_enabled: boolean;
        scope: string;
        owner: string | null;
      }>`select key, default_enabled, scope, owner from platform.feature_flag order by key`.execute(
        admin,
      );
      expect(
        Object.fromEntries(
          flags.map((f) => [f.key, { default: f.default_enabled, scope: f.scope }]),
        ),
      ).toEqual(FEATURE_FLAGS);
      expect(flags.every((f) => f.owner !== null)).toBe(true);
    } finally {
      await admin.destroy();
    }
  });
});

describe('SettingsService on the app_platform pool', () => {
  it('reads every seeded value without falling back', async () => {
    const issues: unknown[] = [];
    const service = createSettingsService({
      load: createPlatformSettingsLoader(platform),
      onIssue: (issue) => issues.push(issue),
    });
    expect(await service.get('limits.lock')).toBe(15);
    expect(await service.get('kyc.tier1')).toEqual({ minor: 100_000n, currency: 'GBP' });
    expect(await service.get('modules.assistant')).toBe(false);
    expect(issues).toEqual([]);
  });
});
