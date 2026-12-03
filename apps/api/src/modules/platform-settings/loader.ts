// story: P21-01, P2-04 · 08 §7 · OQ-63 · Reads platform.setting and the feature-flag defaults
// (platform.feature_flag) in one query on the app_platform pool (platform module).
import { sql, type Kysely } from '@nexus/db';
import { withPlatform } from '@nexus/db/platform';
import type { StoredSetting } from './settings-service';

/** Kysely shape of the columns this module reads. */
export interface SettingsDb {
  'platform.setting': {
    key: string;
    value: unknown;
  };
  'platform.feature_flag': {
    key: string;
    default_enabled: boolean;
  };
}

const SYSTEM = { actorType: 'SYSTEM', actorId: null } as const;

export function createPlatformSettingsLoader(
  db: Kysely<SettingsDb>,
): () => Promise<readonly StoredSetting[]> {
  return () =>
    withPlatform(db, SYSTEM, async (trx) => {
      const { rows } = await sql<StoredSetting>`
        select key, value from platform.setting
        union all
        select key, to_jsonb(default_enabled) from platform.feature_flag`.execute(trx);
      return rows;
    });
}
