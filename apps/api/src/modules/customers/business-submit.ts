// story: C4-04, C4-05, C4-12, C4-13 · screens B03, B04 · 07 §6 · BR-KYB-01, BR-KYB-07, BR-KYB-08,
// BR-KYB-09, BR-KYB-11 · rules 3, 9, 12 · The document checklist and submitting the application.
//   Checklist (B03): the business document types required for its company type, plus the letter of
//   authority when the applicant is not a director (BR-KYB-07), each with its current upload.
//   Submit (C4-05): nothing missing (answers, required documents received, an email for everyone who
//   still has to verify); DRAFT or INFO_REQUESTED -> SUBMITTED. Then the registry is checked again
//   (rule 9, outside any transaction) and differences are recorded for the reviewer (BR-KYB-08):
//   SUBMITTED -> REGISTRY_VERIFIED -> PARTIES_PENDING while anyone still has to verify, else
//   PENDING_REVIEW with the decision due in `kyc.kyb_decision_days` business days (BR-KYB-11).
//   If the registry is unavailable the application stays SUBMITTED ("checking"); submitting again
//   continues from there.
import {
  AppError,
  addBusinessDays,
  customerDocumentView,
  kybApplicationTransition,
  mustVerify,
  peopleProgress,
  type CustomerDocumentView,
  type KybApplicationStatus,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import { docTypes, ownerDocuments, type OwnerDocument } from '../documents';
import type { CompanyRegistryPort } from '../integrations';

export interface ChecklistItem {
  readonly docType: string;
  readonly folder: string;
  readonly required: boolean;
  readonly maxAgeMonths: number | null;
  readonly hasExpiry: boolean;
  readonly maxSizeBytes: number;
  readonly allowedMime: string[];
  readonly document: {
    readonly id: string;
    readonly fileName: string;
    readonly version: number;
    readonly uploadedAt: string;
    readonly customerStatus: CustomerDocumentView;
  } | null;
}

interface AppRow {
  id: string;
  status: KybApplicationStatus;
  version: number;
  applicant_is_director: boolean;
  company_type: string | null;
  registration_number: string | null;
  registration_country: string | null;
  legal_name: string;
  monthly_volume_band: string | null;
  purpose: string | null;
  registry_snapshot: Record<string, unknown> | null;
}

async function loadApp(
  trx: Transaction<unknown>,
  businessId: string,
  lock: boolean,
): Promise<AppRow> {
  const { rows } = await sql<AppRow>`
    select a.id, a.status, a.version, a.applicant_is_director, b.company_type, b.registration_number,
           b.registration_country, b.legal_name, b.monthly_volume_band, b.purpose, b.registry_snapshot
    from customer.business_application a
    join customer.business b on b.customer_id = a.business_customer_id
    where a.business_customer_id = ${businessId}
    ${lock ? sql`for update of a` : sql``}`.execute(trx);
  const row = rows[0];
  if (!row) throw new AppError('NOT_FOUND');
  return row;
}

function buildChecklist(
  app: AppRow,
  types: Awaited<ReturnType<typeof docTypes>>,
  docs: readonly OwnerDocument[],
): ChecklistItem[] {
  return (
    types
      .map((t) => {
        const doc = docs.find((d) => d.docType === t.key) ?? null;
        return {
          docType: t.key,
          folder: t.folder,
          required:
            (app.company_type !== null && t.kybRequiredFor.includes(app.company_type)) ||
            (t.kybWhenNotDirector && !app.applicant_is_director),
          maxAgeMonths: t.maxAgeMonths,
          hasExpiry: t.hasExpiry,
          maxSizeBytes: t.maxSizeBytes,
          allowedMime: [...t.allowedMime],
          document: doc && {
            id: doc.id,
            fileName: doc.fileName,
            version: doc.currentVersion,
            uploadedAt: doc.uploadedAt,
            customerStatus: customerDocumentView(doc.status),
          },
        };
      })
      // A letter of authority is listed only when it is needed or was uploaded anyway.
      .filter(
        (item) => item.required || item.document !== null || item.docType !== 'LETTER_OF_AUTHORITY',
      )
  );
}

/** GET /v1/me/business/{id}/documents (B03): required first, in catalogue order. */
export async function businessChecklist(
  trx: Transaction<unknown>,
  businessId: string,
): Promise<ChecklistItem[]> {
  const app = await loadApp(trx, businessId, false);
  const items = buildChecklist(
    app,
    await docTypes(trx, 'BUSINESS'),
    await ownerDocuments(trx, 'BUSINESS', businessId),
  );
  return [...items.filter((i) => i.required), ...items.filter((i) => !i.required)];
}

interface PartyRow {
  id: string;
  is_director: boolean;
  ownership_pct: string | null;
  verification: 'NOT_STARTED' | 'INVITED' | 'IN_PROGRESS' | 'VERIFIED' | 'FAILED';
  has_email: boolean;
}

async function parties(trx: Transaction<unknown>, businessId: string) {
  const { rows } = await sql<PartyRow>`
    select id, is_director, ownership_pct::text as ownership_pct, verification, email is not null as has_email
    from customer.business_party where business_customer_id = ${businessId} and removed_at is null`.execute(
    trx,
  );
  return rows.map((r) => ({
    id: r.id,
    isDirector: r.is_director,
    ownershipPct: r.ownership_pct,
    verification: r.verification,
    hasEmail: r.has_email,
  }));
}

/** What still stops a submit, as field errors the B04 to-do list can show. */
export async function missingItems(trx: Transaction<unknown>, businessId: string, app: AppRow) {
  const missing: { path: string; code: string }[] = [];
  if (!app.monthly_volume_band)
    missing.push({ path: 'answers.monthlyVolumeBand', code: 'REQUIRED' });
  if (!app.purpose) missing.push({ path: 'answers.purpose', code: 'REQUIRED' });
  const items = buildChecklist(
    app,
    await docTypes(trx, 'BUSINESS'),
    await ownerDocuments(trx, 'BUSINESS', businessId),
  );
  for (const item of items) {
    if (item.required && !item.document?.customerStatus.provided) {
      missing.push({ path: `documents.${item.docType}`, code: 'REQUIRED' });
    }
  }
  for (const p of await parties(trx, businessId)) {
    if (mustVerify(p) && p.verification !== 'VERIFIED' && !p.hasEmail) {
      missing.push({ path: `people.${p.id}.email`, code: 'REQUIRED' });
    }
  }
  return missing;
}

async function move(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  app: { id: string; version: number },
  from: KybApplicationStatus,
  to: KybApplicationStatus,
  extra: ReturnType<typeof sql> = sql``,
): Promise<number> {
  const t = kybApplicationTransition(from, to);
  const { rows } = await sql<{ version: number }>`
    update customer.business_application set status = ${to}, version = version + 1 ${extra}
    where id = ${app.id} and version = ${app.version} returning version`.execute(trx);
  const next = rows[0]?.version;
  if (next === undefined) throw new AppError('CONFLICT_VERSION');
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${ctx.tenantId}, 'business_application', ${app.id}, ${t.event},
            ${JSON.stringify({ applicationId: app.id, from, to })}::jsonb)`.execute(trx);
  return next;
}

export interface SubmitDeps {
  readonly registry: CompanyRegistryPort;
  /** kyc.kyb_decision_days (BR-KYB-11). */
  readonly decisionDays: number;
  /** England and Wales bank holidays, ISO dates (none by default). */
  readonly holidays?: ReadonlySet<string>;
}

/** POST /v1/me/business/{id}/submit. Returns the status the application reached. */
export async function submitApplication(
  deps: SubmitDeps,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  businessId: string,
  run: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>,
  now: Date = new Date(),
): Promise<KybApplicationStatus> {
  const submitted = await run(async (trx) => {
    const app = await loadApp(trx, businessId, true);
    if (app.status === 'SUBMITTED') return app;
    if (app.status !== 'DRAFT' && app.status !== 'INFO_REQUESTED') {
      throw new AppError('INVALID_STATE_TRANSITION');
    }
    const missing = await missingItems(trx, businessId, app);
    if (missing.length > 0) throw new AppError('APPLICATION_INCOMPLETE', { fields: missing });
    const version = await move(
      trx,
      ctx,
      app,
      app.status,
      'SUBMITTED',
      sql`, submitted_at = ${now}`,
    );
    // Open to-dos are done once the business resubmits (C4-13).
    await sql`update customer.business_todo set status = 'DONE', done_at = ${now}
              where business_customer_id = ${businessId} and status = 'OPEN'`.execute(trx);
    await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
      action: 'business.application.submit',
      targetType: 'business_application',
      targetId: app.id,
      after: { from: app.status },
    });
    return { ...app, status: 'SUBMITTED' as const, version };
  });

  if (!submitted.registration_number || !submitted.registration_country) return 'SUBMITTED';
  let company;
  try {
    company = await deps.registry.company(
      submitted.registration_country,
      submitted.registration_number,
    );
  } catch {
    return 'SUBMITTED';
  }
  const differences: string[] = [];
  if (!company) differences.push('NOT_FOUND');
  else {
    if (company.legalName !== submitted.legal_name) differences.push('LEGAL_NAME');
    if (company.companyStatus !== 'ACTIVE') differences.push('STATUS');
    const snap = submitted.registry_snapshot ?? {};
    if (snap.officers !== company.officers.length) differences.push('OFFICERS');
    if (snap.owners !== company.owners.length) differences.push('OWNERS');
  }

  return run(async (trx) => {
    const app = await loadApp(trx, businessId, true);
    if (app.status !== 'SUBMITTED') return app.status;
    await sql`
      update customer.business set registry_checked_at = ${now},
        registry_snapshot = coalesce(registry_snapshot, '{}'::jsonb)
          || jsonb_build_object('recheck', ${JSON.stringify({ at: now.toISOString(), differences })}::jsonb)
      where customer_id = ${businessId}`.execute(trx);
    const version = await move(trx, ctx, app, 'SUBMITTED', 'REGISTRY_VERIFIED');
    const progress = peopleProgress(await parties(trx, businessId));
    if (progress.outstanding.length > 0) {
      await move(trx, ctx, { id: app.id, version }, 'REGISTRY_VERIFIED', 'PARTIES_PENDING');
      return 'PARTIES_PENDING';
    }
    const due = addBusinessDays(now, deps.decisionDays, deps.holidays);
    await move(
      trx,
      ctx,
      { id: app.id, version },
      'REGISTRY_VERIFIED',
      'PENDING_REVIEW',
      sql`, complete_at = ${now}, decision_due_at = ${due}`,
    );
    return 'PENDING_REVIEW';
  });
}

export interface BusinessTodo {
  readonly id: string;
  readonly kind: 'DOCUMENT' | 'PERSON' | 'ANSWER' | 'OTHER';
  readonly docType: string | null;
  readonly message: string;
  readonly done: boolean;
  readonly createdAt: string;
}

/** GET /v1/me/business/{id}/todos (B04): the reviewer's requests, open first. */
export async function businessTodos(
  trx: Transaction<unknown>,
  businessId: string,
): Promise<BusinessTodo[]> {
  const { rows } = await sql<{
    id: string;
    kind: BusinessTodo['kind'];
    doc_type: string | null;
    message: string;
    status: 'OPEN' | 'DONE';
    created_at: Date;
  }>`
    select id, kind, doc_type, message, status, created_at from customer.business_todo
    where business_customer_id = ${businessId}
    order by status = 'DONE', created_at desc`.execute(trx);
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    docType: r.doc_type,
    message: r.message,
    done: r.status === 'DONE',
    createdAt: r.created_at.toISOString(),
  }));
}
