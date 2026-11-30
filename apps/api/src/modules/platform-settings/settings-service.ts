// story: P21-01 · 25 (BR-ST-03, BR-ST-04) · CLAUDE.md rules 10, 13 · OQ-63
// Typed reads of platform settings, the only way other code gets a setting value. All 63 rows are
// read in one query and kept for 30 s per function instance: BR-ST-03 ("caches refresh within
// 30 s") holds on every instance without a cross-instance signal. The change path (P21-03 / S14-08)
// writes the setting.changed outbox event and calls bust() so its own instance sees the new value
// at once. A value that is missing or fails its guard rails falls back to the registry default and
// is reported (never logged with its value). If the database cannot be read, the call fails:
// settings include kill switches (modules.send), so there is no silent default for a whole outage.
import {
  FEATURE_FLAGS,
  FEATURE_FLAG_KEYS,
  SETTING_KEYS,
  parseSetting,
  type FeatureFlagKey,
  type SettingKey,
  type SettingValue,
} from '@nexus/core';

/** BR-ST-03. */
export const SETTINGS_CACHE_TTL_MS = 30_000;

export interface StoredSetting {
  readonly key: string;
  readonly value: unknown;
}

export interface SettingIssue {
  readonly key: SettingKey | FeatureFlagKey;
  readonly issue: 'missing' | 'invalid';
}

export interface SettingsServiceOptions {
  /** Reads every row of platform.setting (see createPlatformSettingsLoader). */
  readonly load: () => Promise<readonly StoredSetting[]>;
  readonly ttlMs?: number;
  readonly now?: () => number;
  /** Called once per load for each setting that fell back to its default. */
  readonly onIssue?: (issue: SettingIssue) => void;
}

export interface SettingsService {
  get<K extends SettingKey>(key: K): Promise<SettingValue<K>>;
  getMany<const K extends readonly SettingKey[]>(
    keys: K,
  ): Promise<{ readonly [I in K[number]]: SettingValue<I> }>;
  /** P2-04: a feature flag's platform default (platform.feature_flag, same 30 s cache). */
  flagDefault(key: FeatureFlagKey): Promise<boolean>;
  /** Drops this instance's cache; the next read goes to the database. */
  bust(): void;
}

type Snapshot = ReadonlyMap<string, unknown>;

function logIssue({ key, issue }: SettingIssue): void {
  console.warn(
    JSON.stringify({
      level: 'warn',
      msg: 'platform setting fell back to its default',
      alert: 'settings.fallback',
      key,
      issue,
    }),
  );
}

export function createSettingsService({
  load,
  ttlMs = SETTINGS_CACHE_TTL_MS,
  now = Date.now,
  onIssue = logIssue,
}: SettingsServiceOptions): SettingsService {
  let cached: { snapshot: Snapshot; expiresAt: number } | null = null;
  let inFlight: Promise<Snapshot> | null = null;
  // Bumped by bust(), so a load that started before the bust never repopulates the cache.
  let generation = 0;

  async function loadSnapshot(): Promise<Snapshot> {
    const rows = await load();
    const stored = new Map(rows.map((row) => [row.key, row.value]));
    const snapshot = new Map<string, unknown>();
    for (const key of SETTING_KEYS) {
      const parsed = parseSetting(key, stored.get(key));
      if (parsed.issue) onIssue({ key, issue: parsed.issue });
      snapshot.set(key, parsed.value);
    }
    for (const key of FEATURE_FLAG_KEYS) {
      const raw = stored.get(key);
      if (typeof raw === 'boolean') {
        snapshot.set(key, raw);
      } else {
        onIssue({ key, issue: raw === undefined || raw === null ? 'missing' : 'invalid' });
        snapshot.set(key, FEATURE_FLAGS[key].default);
      }
    }
    return snapshot;
  }

  function current(): Promise<Snapshot> {
    if (cached && now() < cached.expiresAt) return Promise.resolve(cached.snapshot);
    if (inFlight) return inFlight;
    const startedIn = generation;
    const pending = loadSnapshot().then((snapshot) => {
      if (startedIn === generation) cached = { snapshot, expiresAt: now() + ttlMs };
      return snapshot;
    });
    inFlight = pending;
    const clear = () => {
      if (inFlight === pending) inFlight = null;
    };
    // Handles the rejection on this branch only; callers still receive it from `pending`.
    pending.then(clear, clear);
    return pending;
  }

  return {
    async get(key) {
      const snapshot = await current();
      return snapshot.get(key) as SettingValue<typeof key>;
    },
    async getMany(keys) {
      const snapshot = await current();
      return Object.fromEntries(keys.map((key) => [key, snapshot.get(key)])) as never;
    },
    async flagDefault(key) {
      const snapshot = await current();
      return snapshot.get(key) as boolean;
    },
    bust() {
      generation += 1;
      cached = null;
      inFlight = null;
    },
  };
}
