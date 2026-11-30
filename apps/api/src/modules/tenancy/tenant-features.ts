// story: P21-02 · 09 §1 · BR-ST-01 · rule 4 · A tenant's own feature switches (the tenant layer of
// platform AND plan AND tenant), read in that tenant's withTenant() transaction so RLS limits the
// rows to it. A SYSTEM actor: this is a lookup about the tenant, made for whoever is calling.
// Cached per tenant for 30 s per instance, like platform settings (BR-ST-03), so a guarded route
// does not open an extra transaction on every request.
import { withTenant, type Kysely } from '@nexus/db';

/** Kysely shape of the columns this module reads. */
export interface TenantFeatureDb {
  'tenancy.tenant_feature': {
    tenant_id: string;
    feature_key: string;
    enabled: boolean;
  };
}

/** feature key → the tenant's switch. Keys without a row are not in the map (= On). */
export type TenantFeatureReader = (tenantId: string) => Promise<ReadonlyMap<string, boolean>>;

export const TENANT_FEATURE_CACHE_TTL_MS = 30_000;

export function createTenantFeatureReader(
  db: Kysely<TenantFeatureDb>,
  { ttlMs = TENANT_FEATURE_CACHE_TTL_MS, now = Date.now } = {},
): TenantFeatureReader {
  const cache = new Map<string, { switches: ReadonlyMap<string, boolean>; expiresAt: number }>();
  return async (tenantId) => {
    const hit = cache.get(tenantId);
    if (hit && now() < hit.expiresAt) return hit.switches;
    const rows = await withTenant(db, { tenantId, actorType: 'SYSTEM', actorId: null }, (trx) =>
      trx.selectFrom('tenancy.tenant_feature').select(['feature_key', 'enabled']).execute(),
    );
    const switches = new Map(rows.map((row) => [row.feature_key, row.enabled]));
    cache.set(tenantId, { switches, expiresAt: now() + ttlMs });
    return switches;
  };
}
