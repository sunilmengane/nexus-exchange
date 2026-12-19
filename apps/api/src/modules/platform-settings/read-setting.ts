// story: P4-03 · rule 10 · One setting read inside a worker's own transaction (platform.setting,
// app_platform), for handlers that have no settings service of their own. Falls back to the
// registry default like the service does, and is never cached: a handler runs rarely.
import { parseSetting, type SettingKey, type SettingValue } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';

export async function readSetting<K extends SettingKey>(
  trx: Transaction<unknown>,
  key: K,
): Promise<SettingValue<K>> {
  const { rows } = await sql<{ value: unknown }>`
    select value from platform.setting where key = ${key}`.execute(trx);
  return parseSetting(key, rows[0]?.value).value;
}
