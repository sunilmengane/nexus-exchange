// story: P17-01 · ADR-016 · Per-tenant data keys: created once per tenant by platform code (tenant
// set-up), read by tenant requests inside withTenant() (RLS: only their own). Unwrapped keys are
// kept in memory for a few minutes so a busy tenant does not unwrap on every request.
import { randomBytes } from 'node:crypto';
import { sql, type Transaction } from '@nexus/db';
import { tenantKeys, type TenantKeys } from './field-cipher';
import type { KeyProvider } from './key-provider';

export const TENANT_KEY_CACHE_MS = 5 * 60_000;

export class TenantKeyMissingError extends Error {
  constructor(tenantId: string) {
    super(`no data key for tenant ${tenantId}`);
    this.name = 'TenantKeyMissingError';
  }
}

/** Platform transaction (tenant set-up): creates the tenant's data key unless it already has one. */
export async function ensureTenantDataKey(
  trx: Transaction<unknown>,
  provider: KeyProvider,
  tenantId: string,
): Promise<void> {
  const wrapped = await provider.wrap(randomBytes(32));
  await sql`
    insert into platform.tenant_data_key (tenant_id, wrapped_key, master_key_id)
    values (${tenantId}, ${wrapped}, ${provider.keyId})
    on conflict (tenant_id) do nothing`.execute(trx);
}

export interface TenantKeyring {
  /** The keys of the transaction's tenant (withTenant: RLS returns only that tenant's key). */
  forTenant(trx: Transaction<unknown>, tenantId: string): Promise<TenantKeys>;
}

export function tenantKeyring(provider: KeyProvider, now: () => number = Date.now): TenantKeyring {
  const cache = new Map<string, { keys: TenantKeys; until: number }>();
  return {
    async forTenant(trx, tenantId) {
      const hit = cache.get(tenantId);
      if (hit && hit.until > now()) return hit.keys;
      const { rows } = await sql<{ wrapped_key: string }>`
        select wrapped_key from platform.tenant_data_key where tenant_id = ${tenantId}`.execute(
        trx,
      );
      const wrapped = rows[0]?.wrapped_key;
      if (!wrapped) throw new TenantKeyMissingError(tenantId);
      const keys = tenantKeys(tenantId, await provider.unwrap(wrapped));
      cache.set(tenantId, { keys, until: now() + TENANT_KEY_CACHE_MS });
      return keys;
    },
  };
}
