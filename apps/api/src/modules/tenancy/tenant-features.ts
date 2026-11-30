// story: P21-02 · 09 §1 · BR-ST-01 · rule 4 · A tenant's own feature switches (the tenant layer of
// platform AND plan AND tenant), read in that tenant's withTenant() transaction so RLS limits the
// rows to it. A SYSTEM actor: this is a lookup about the tenant, made for whoever is calling.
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

export function createTenantFeatureReader(db: Kysely<TenantFeatureDb>): TenantFeatureReader {
  return async (tenantId) => {
    const rows = await withTenant(db, { tenantId, actorType: 'SYSTEM', actorId: null }, (trx) =>
      trx.selectFrom('tenancy.tenant_feature').select(['feature_key', 'enabled']).execute(),
    );
    return new Map(rows.map((row) => [row.feature_key, row.enabled]));
  };
}
