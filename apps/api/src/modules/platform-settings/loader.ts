// story: P21-01 · 08 §7 · OQ-63 · Reads platform.setting on the app_platform pool (platform module).
import type { Kysely } from '@nexus/db';
import { withPlatform } from '@nexus/db/platform';
import type { StoredSetting } from './settings-service';

/** Kysely shape of the columns this module reads. */
export interface SettingsDb {
  'platform.setting': {
    key: string;
    value: unknown;
  };
}

const SYSTEM = { actorType: 'SYSTEM', actorId: null } as const;

export function createPlatformSettingsLoader(
  db: Kysely<SettingsDb>,
): () => Promise<readonly StoredSetting[]> {
  return () =>
    withPlatform(db, SYSTEM, (trx) =>
      trx.selectFrom('platform.setting').select(['key', 'value']).execute(),
    );
}
