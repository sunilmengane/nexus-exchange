// story: C2-01 · 04a C2-01 AC1 (accept T&Cs + privacy, versioned record) · 09 §13 content.legal_document,
// content.acceptance · rules 4, 11 · Which legal documents a tenant's customers accept, and the record of
// who accepted which exact version. In the caller's withTenant() transaction: RLS shows the platform's
// documents and the tenant's own, never another tenant's.
//   currentLegal()     the terms and privacy notice in force: per type, the tenant's own version in
//                      force wins over the platform's; within one owner the latest in force wins.
//   recordAcceptance() records acceptance of documents that are in force for this tenant now; an old,
//                      future, unknown or other tenant's document is refused (VALIDATION_FAILED).
import { isIP } from 'node:net';
import { AppError } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';

export const LEGAL_DOCUMENT_TYPES = ['TERMS', 'PRIVACY', 'COMPLAINTS', 'FEES', 'COOKIES'] as const;
export type LegalDocumentType = (typeof LEGAL_DOCUMENT_TYPES)[number];

export interface LegalDoc {
  readonly id: string;
  /** Null: the platform's version. */
  readonly tenantId: string | null;
  readonly type: LegalDocumentType;
  readonly version: number;
  readonly effectiveFrom: Date;
  readonly materialChange: boolean;
  readonly bodyMd: string;
}

interface LegalRow {
  id: string;
  tenant_id: string | null;
  type: LegalDocumentType;
  version: number;
  effective_from: Date;
  material_change: boolean;
  body_md: string;
}

const toDoc = (r: LegalRow): LegalDoc => ({
  id: r.id,
  tenantId: r.tenant_id,
  type: r.type,
  version: r.version,
  effectiveFrom: r.effective_from,
  materialChange: r.material_change,
  bodyMd: r.body_md,
});

/** The document in force per type for this tenant (types without one are missing). */
async function inForce(
  trx: Transaction<unknown>,
  tenantId: string,
  types: readonly LegalDocumentType[],
): Promise<Map<LegalDocumentType, LegalDoc>> {
  const { rows } = await sql<LegalRow>`
    select distinct on (type) id, tenant_id, type, version, effective_from, material_change, body_md
    from content.legal_document
    where type = any(${[...types]}::text[]) and effective_from <= now()
      and (tenant_id = ${tenantId}::uuid or tenant_id is null)
    order by type, (tenant_id is null), effective_from desc, version desc`.execute(trx);
  return new Map(rows.map((r) => [r.type, toDoc(r)]));
}

/** The terms and privacy notice a customer of this tenant accepts now. */
export async function currentLegal(
  trx: Transaction<unknown>,
  tenantId: string,
): Promise<{ terms: LegalDoc; privacy: LegalDoc }> {
  const docs = await inForce(trx, tenantId, ['TERMS', 'PRIVACY']);
  const terms = docs.get('TERMS');
  const privacy = docs.get('PRIVACY');
  // Configuration, not the customer's doing: nobody can sign up until both are published.
  if (!terms || !privacy) throw new Error('no terms or privacy notice in force for this tenant');
  return { terms, privacy };
}

/** One type's document in force for this tenant, or null (GET /v1/public/legal/{type}). */
export async function legalInForce(
  trx: Transaction<unknown>,
  tenantId: string,
  type: LegalDocumentType,
): Promise<LegalDoc | null> {
  return (await inForce(trx, tenantId, [type])).get(type) ?? null;
}

/** Records that `accountId` accepted these exact documents, from `ip` (accepting again is a no-op). */
export async function recordAcceptance(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  accountId: string,
  docIds: readonly string[],
  ip: string | null,
): Promise<void> {
  const ids = [...new Set(docIds)];
  if (ids.length === 0 || ids.some((id) => !/^[0-9a-f-]{36}$/i.test(id))) {
    throw new AppError('VALIDATION_FAILED');
  }
  const { rows } = await sql<{ id: string; type: LegalDocumentType }>`
    select id, type from content.legal_document where id = any(${ids}::uuid[])`.execute(trx);
  const current = await inForce(
    trx,
    ctx.tenantId,
    rows.map((r) => r.type),
  );
  const accepted = rows.filter((r) => current.get(r.type)?.id === r.id);
  if (accepted.length !== ids.length) throw new AppError('VALIDATION_FAILED');
  const from = ip && isIP(ip) ? ip : null;
  for (const { id } of accepted) {
    await sql`
      insert into content.acceptance (tenant_id, user_id, legal_document_id, ip)
      values (${ctx.tenantId}::uuid, ${accountId}::uuid, ${id}::uuid, ${from}::inet)
      on conflict (user_id, legal_document_id) do nothing`.execute(trx);
  }
}
