// story: P21-01 · 25 §1 (BR-ST-03: changes visible within 30 s) · rule 10 · OQ-63 · Reads platform
// settings for the rest of the API. The whole registry (63 small rows) is loaded at once on the
// app_platform pool and kept for 30 seconds; concurrent callers share one load. A failed load is an
// error (fail closed), never a hard-coded fallback.
import { decodeSetting, isSettingKey, type SettingKey, type SettingValue } from '@nexus/core';
import { sql, type Kysely } from '@nexus/db';
import { withPlatform } from '@nexus/db/platform';

export interface SettingsService {
  get<K extends SettingKey>(key: K): Promise<SettingValue<K>>;
}

export interface SettingsServiceOptions {
  /** How long a loaded registry is used (BR-ST-03: at most 30 s). */
  readonly ttlMs?: number;
  readonly now?: () => number;
}

const SYSTEM = { actorType: 'SYSTEM', actorId: null } as const;

export class SettingMissingError extends Error {
  constructor(key: string) {
    super(`setting ${key} is not in platform.setting`);
    this.name = 'SettingMissingError';
  }
}

export function createSettingsService(
  platformDb: Kysely<unknown>,
  { ttlMs = 30_000, now = Date.now }: SettingsServiceOptions = {},
): SettingsService {
  let cached: { at: number; values: Map<string, unknown> } | null = null;
  let loading: Promise<Map<string, unknown>> | null = null;

  async function load(): Promise<Map<string, unknown>> {
    const rows = await withPlatform(platformDb, SYSTEM, async (trx) => {
      const { rows } = await sql<{ key: string; value: unknown }>`
        select key, value from platform.setting`.execute(trx);
      return rows;
    });
    const values = new Map<string, unknown>();
    for (const { key, value } of rows) {
      // Decode everything now, so a bad value fails the load rather than one caller later.
      if (isSettingKey(key)) values.set(key, decodeSetting(key, value));
    }
    return values;
  }

  async function registry(): Promise<Map<string, unknown>> {
    if (cached && now() - cached.at < ttlMs) return cached.values;
    loading ??= load()
      .then((values) => {
        cached = { at: now(), values };
        return values;
      })
      .finally(() => {
        loading = null;
      });
    return loading;
  }

  return {
    async get(key) {
      const values = await registry();
      if (!values.has(key)) throw new SettingMissingError(key);
      return values.get(key) as SettingValue<typeof key>;
    },
  };
}
