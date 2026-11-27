// story: P22-02 · 08 §7 · Platform work across tenants, on the app_platform pool. Only platform
// modules, platform routes and workers may import this entry point (`@nexus/db/platform`);
// dependency-cruiser rule `platform-db-only-in-platform-code` enforces it (OQ-63 lists the modules).
import type { Kysely, Transaction } from 'kysely';
import { platformSettings, type PlatformContext } from './context';
import { inContext } from './database';

export type { PlatformContext } from './context';

export function withPlatform<DB, T>(
  db: Kysely<DB>,
  ctx: PlatformContext,
  fn: (trx: Transaction<DB>) => Promise<T>,
): Promise<T> {
  return inContext(db, platformSettings(ctx), fn);
}
