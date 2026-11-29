// story: P2-01, C2-03 · 11 §1 ("tenant from Host") · 14 · Which tenant a hostname belongs to, for
// public and customer routes before any tenant context exists (tenancy.resolve_host: verified hosts
// only, case and port ignored).
import { sql, type Kysely } from '@nexus/db';

export interface HostTenant {
  readonly tenantId: string;
  readonly slug: string;
  readonly status: string;
}

export async function resolveHost(db: Kysely<unknown>, host: string): Promise<HostTenant | null> {
  if (!/^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/.test(host)) return null;
  const { rows } = await sql<{ tenant_id: string; slug: string; status: string }>`
    select tenant_id, slug, status from tenancy.resolve_host(${host})`.execute(db);
  const row = rows[0];
  return row ? { tenantId: row.tenant_id, slug: row.slug, status: row.status } : null;
}
