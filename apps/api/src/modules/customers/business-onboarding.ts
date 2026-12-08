// story: C4-01, C4-02, C4-10, C4-13 · screens B01, B04 · 11 §3 (KYB) · 07 §6 · BR-KYB-06..09, BR-KYB-11
// · rules 3, 4, 9, 11, 12 · Starting and reading a business's KYB application.
//   Start (B01): the company comes from the registry port (rule 9), never from the browser
//   (BR-KYB-08); type and status must be eligible (BR-KYB-06, C4-01). One transaction, run as the new
//   business (app.customer_id = its id, so RLS lets the applicant create it): the business customer
//   (REGISTERED, BUS- reference), its registry facts, the applicant as OWNER, the application
//   (DRAFT) and the directors and owners from the registry, names encrypted (rule 11). The applicant
//   is the officer they chose, or an authorised person who must upload a letter of authority
//   (BR-KYB-07). A verified applicant is reused, not asked to verify again (BR-KYB-09).
//   Read (B04): company, answers, people with progress, and the status as the business sees it
//   (rule 12: never a reason).
import {
  AppError,
  customerKybView,
  kybIneligibleReasons,
  mustVerify,
  peopleProgress,
  type CustomerKybView,
  type KybApplicationStatus,
  type PartyVerification,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { randomUUID } from 'node:crypto';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import type { CompanyRegistryPort, RegistryCompany, RegistrySearchHit } from '../integrations';
import { decryptField, encryptField, type TenantKeys } from '../../security';

export const BUSINESS_PARTY_FIELD = {
  firstName: 'business_party_first_name',
  lastName: 'business_party_last_name',
  dob: 'business_party_dob',
  email: 'business_party_email',
} as const;

export const MONTHLY_VOLUME_BANDS = [
  'UP_TO_10K',
  'FROM_10K_TO_40K',
  'FROM_40K_TO_60K',
  'FROM_60K_TO_100K',
  'OVER_100K',
] as const;
export const BUSINESS_PURPOSES = [
  'PAYING_SUPPLIERS',
  'PAYING_STAFF',
  'PAYING_CONTRACTORS',
  'INTRA_GROUP',
  'OTHER',
] as const;

type Run = <T>(
  ctx: TenantContext,
  fn: (trx: Transaction<unknown>, keys: TenantKeys) => Promise<T>,
) => Promise<T>;

/** POST /v1/customer/business/registry-search (B01). */
export async function searchRegistry(
  port: CompanyRegistryPort,
  country: string,
  query: string,
): Promise<RegistrySearchHit[]> {
  return port.search(country, query);
}

export interface StartApplicationInput {
  readonly country: 'GB';
  readonly registrationNumber: string;
  /** The registry officer the applicant says they are; null for an authorised person (BR-KYB-07). */
  readonly applicantOfficerRef: string | null;
}

export interface StartedApplication {
  readonly businessId: string;
  readonly applicationId: string;
}

const norm = (s: string) => s.trim().toUpperCase().replace(/\s+/g, ' ');

interface PartySeed {
  readonly registryRef: string;
  readonly partyType: 'INDIVIDUAL' | 'CORPORATE';
  readonly firstName: string;
  readonly lastName: string;
  readonly nationality: string | null;
  readonly isDirector: boolean;
  readonly ownershipPct: string | null;
}

/** Officers who direct the company (directors, LLP members) and every published owner, merged by name. */
export function partiesFromRegistry(company: RegistryCompany): PartySeed[] {
  const parties: PartySeed[] = company.officers
    .filter((o) => o.role === 'DIRECTOR' || o.role === 'MEMBER')
    .map((o) => ({
      registryRef: o.registryRef,
      partyType: 'INDIVIDUAL' as const,
      firstName: o.firstName,
      lastName: o.lastName,
      nationality: o.nationality,
      isDirector: true,
      ownershipPct: null,
    }));
  for (const owner of company.owners) {
    const same = parties.findIndex(
      (p) =>
        owner.kind === 'INDIVIDUAL' &&
        norm(`${p.firstName} ${p.lastName}`) === norm(`${owner.firstName} ${owner.lastName}`),
    );
    const existing = parties[same];
    if (existing) {
      parties[same] = { ...existing, ownershipPct: owner.ownershipPct };
    } else {
      parties.push({
        registryRef: owner.registryRef,
        partyType: owner.kind,
        firstName: owner.firstName,
        lastName: owner.lastName,
        nationality: null,
        isDirector: false,
        ownershipPct: owner.ownershipPct,
      });
    }
  }
  return parties;
}

async function applicantIsVerified(
  trx: Transaction<unknown>,
  customerId: string,
): Promise<boolean> {
  const { rows } = await sql<{ ok: boolean }>`
    select status = 'ACTIVE' and kyc_tier in ('T1', 'T2', 'T3') as ok
    from customer.customer where id = ${customerId} and type = 'INDIVIDUAL'`.execute(trx);
  return rows[0]?.ok ?? false;
}

/**
 * POST /v1/customer/business. `personal` is the applicant's own context; `run` opens a withTenant()
 * transaction for a context. The registry is called before any transaction (no trx waits on it).
 */
export async function startApplication(
  port: CompanyRegistryPort,
  personal: TenantContext,
  meta: AuditRequestMeta,
  input: StartApplicationInput,
  run: Run,
): Promise<StartedApplication> {
  if (!personal.customerId || !personal.actorId) throw new AppError('FORBIDDEN');
  const company = await port.company(input.country, input.registrationNumber);
  if (!company) throw new AppError('NOT_FOUND');
  const reasons = kybIneligibleReasons({
    companyType: company.companyType,
    companyStatus: company.companyStatus,
    // Authorisation is checked at submit, when a letter of authority may have been uploaded.
    applicantIsDirector: true,
    hasLetterOfAuthority: false,
  });
  if (reasons.length > 0) {
    throw new AppError('BUSINESS_NOT_ELIGIBLE', {
      fields: reasons.map((code) => ({ path: 'company', code })),
    });
  }
  const parties = partiesFromRegistry(company);
  const applicant =
    input.applicantOfficerRef === null
      ? null
      : parties.find((p) => p.isDirector && p.registryRef === input.applicantOfficerRef);
  if (input.applicantOfficerRef !== null && !applicant) {
    throw new AppError('VALIDATION_FAILED', {
      fields: [{ path: 'applicantOfficerRef', code: 'NOT_A_DIRECTOR' }],
    });
  }

  const verified = await run(personal, (trx) =>
    applicantIsVerified(trx, personal.customerId ?? ''),
  );
  const businessId = randomUUID();
  const ctx: TenantContext = { ...personal, customerId: businessId };

  try {
    return await run(ctx, async (trx, keys) => {
      const { rows: refRows } = await sql<{ ref: string }>`
        select customer.next_business_ref() as ref`.execute(trx);
      await sql`
        insert into customer.customer (id, tenant_id, type, status, customer_ref, residence_country)
        values (${businessId}, ${ctx.tenantId}, 'BUSINESS', 'REGISTERED', ${refRows[0]?.ref}, ${company.country})`.execute(
        trx,
      );
      await sql`
        insert into customer.business (customer_id, tenant_id, legal_name, registration_number,
          registration_country, incorporation_date, registered_address, industry_code, company_type,
          company_status, sic_codes, registry_source, registry_checked_at, registry_snapshot)
        values (${businessId}, ${ctx.tenantId}, ${company.legalName}, ${company.registrationNumber},
          ${company.country}, ${company.incorporatedOn}, ${JSON.stringify(company.registeredAddress)}::jsonb,
          ${company.sicCodes[0] ?? null}, ${company.companyType}, ${company.companyStatus},
          ${company.sicCodes as string[]}, ${port.source}, now(),
          ${JSON.stringify({ legalName: company.legalName, incorporatedOn: company.incorporatedOn, registeredAddress: company.registeredAddress, sicCodes: company.sicCodes, companyStatus: company.companyStatus, officers: company.officers.length, owners: company.owners.length })}::jsonb)`.execute(
        trx,
      );
      await sql`
        insert into customer.customer_user (customer_id, user_id, tenant_id, biz_role, status)
        values (${businessId}, ${ctx.actorId}, ${ctx.tenantId}, 'OWNER', 'ACTIVE')`.execute(trx);
      const { rows: appRows } = await sql<{ id: string }>`
        insert into customer.business_application (tenant_id, business_customer_id, applicant_user_id,
          applicant_is_director)
        values (${ctx.tenantId}, ${businessId}, ${ctx.actorId}, ${applicant !== null})
        returning id`.execute(trx);
      const applicationId = appRows[0]?.id;
      if (!applicationId) throw new AppError('INTERNAL_ERROR');

      for (const p of parties) {
        const isApplicant = applicant?.registryRef === p.registryRef;
        const reused = isApplicant && verified;
        await sql`
          insert into customer.business_party (tenant_id, business_customer_id, party_type, first_name,
            last_name, nationality, is_director, ownership_pct, is_applicant, source,
            person_customer_id, verification, verified_at)
          values (${ctx.tenantId}, ${businessId}, ${p.partyType},
            ${encryptField(keys, BUSINESS_PARTY_FIELD.firstName, p.firstName)},
            ${encryptField(keys, BUSINESS_PARTY_FIELD.lastName, p.lastName)},
            ${p.nationality}, ${p.isDirector}, ${p.ownershipPct}, ${isApplicant}, 'REGISTRY',
            ${isApplicant ? personal.customerId : null},
            ${reused ? 'VERIFIED' : 'NOT_STARTED'}, ${reused ? sql`now()` : null})`.execute(trx);
      }

      await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
        action: 'business.application.start',
        targetType: 'business_application',
        targetId: applicationId,
        after: {
          registrationNumber: company.registrationNumber,
          companyType: company.companyType,
          applicantIsDirector: applicant !== null,
          people: parties.length,
        },
      });
      return { businessId, applicationId };
    });
  } catch (error) {
    if ((error as { code?: string }).code === '23505') {
      throw new AppError('BUSINESS_ALREADY_REGISTERED');
    }
    throw error;
  }
}

export interface ApplicationPerson {
  readonly id: string;
  readonly name: string;
  readonly isDirector: boolean;
  readonly ownershipPct: string | null;
  readonly isApplicant: boolean;
  readonly fromRegistry: boolean;
  readonly mustVerify: boolean;
  readonly verification: PartyVerification;
}

export interface ApplicationView {
  readonly businessId: string;
  readonly applicationId: string;
  readonly customerRef: string;
  readonly version: number;
  readonly customerStatus: CustomerKybView;
  readonly company: {
    readonly legalName: string;
    readonly registrationNumber: string | null;
    readonly companyType: string | null;
    readonly incorporatedOn: string | null;
    readonly registeredAddress: unknown;
    readonly sicCodes: string[];
  };
  readonly answers: {
    readonly tradingName: string | null;
    readonly website: string | null;
    readonly monthlyVolumeBand: string | null;
    readonly purpose: string | null;
  };
  readonly applicantIsDirector: boolean;
  readonly people: ApplicationPerson[];
  readonly peopleProgress: { readonly required: number; readonly verified: number };
  readonly submittedAt: string | null;
  readonly decisionDueAt: string | null;
}

interface ApplicationRow {
  id: string;
  business_customer_id: string;
  customer_ref: string;
  status: KybApplicationStatus;
  version: number;
  applicant_is_director: boolean;
  submitted_at: Date | null;
  decision_due_at: Date | null;
  legal_name: string;
  trading_name: string | null;
  registration_number: string | null;
  company_type: string | null;
  incorporation_date: string | null;
  registered_address: unknown;
  sic_codes: string[] | null;
  website: string | null;
  monthly_volume_band: string | null;
  purpose: string | null;
}

interface PartyRow {
  id: string;
  first_name: string;
  last_name: string;
  is_director: boolean;
  ownership_pct: string | null;
  is_applicant: boolean;
  source: 'REGISTRY' | 'BUSINESS';
  verification: PartyVerification;
}

export async function loadParties(trx: Transaction<unknown>, keys: TenantKeys, businessId: string) {
  const { rows } = await sql<PartyRow>`
    select id, first_name, last_name, is_director, ownership_pct::text as ownership_pct, is_applicant,
           source, verification
    from customer.business_party
    where business_customer_id = ${businessId} and removed_at is null
    order by is_applicant desc, is_director desc, ownership_pct desc nulls last, created_at`.execute(
    trx,
  );
  return rows.map((r): ApplicationPerson => {
    const party = {
      id: r.id,
      isDirector: r.is_director,
      ownershipPct: r.ownership_pct,
      verification: r.verification,
    };
    return {
      ...party,
      name: `${decryptField(keys, BUSINESS_PARTY_FIELD.firstName, r.first_name)} ${decryptField(keys, BUSINESS_PARTY_FIELD.lastName, r.last_name)}`.trim(),
      isApplicant: r.is_applicant,
      fromRegistry: r.source === 'REGISTRY',
      mustVerify: mustVerify(party),
    };
  });
}

/** GET /v1/me/business/{id}/application (B01–B04). `trx` runs as the business (actingFor). */
export async function getApplication(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  businessId: string,
): Promise<ApplicationView> {
  const { rows } = await sql<ApplicationRow>`
    select a.id, a.business_customer_id, c.customer_ref, a.status, a.version, a.applicant_is_director,
           a.submitted_at, a.decision_due_at, b.legal_name, b.trading_name, b.registration_number,
           b.company_type, b.incorporation_date::text as incorporation_date, b.registered_address,
           b.sic_codes, b.website, b.monthly_volume_band, b.purpose
    from customer.business_application a
    join customer.customer c on c.id = a.business_customer_id
    join customer.business b on b.customer_id = a.business_customer_id
    where a.business_customer_id = ${businessId}`.execute(trx);
  const r = rows[0];
  if (!r) throw new AppError('NOT_FOUND');
  const people = await loadParties(trx, keys, businessId);
  const progress = peopleProgress(people);
  return {
    businessId: r.business_customer_id,
    applicationId: r.id,
    customerRef: r.customer_ref,
    version: r.version,
    customerStatus: customerKybView(r.status),
    company: {
      legalName: r.legal_name,
      registrationNumber: r.registration_number,
      companyType: r.company_type,
      incorporatedOn: r.incorporation_date,
      registeredAddress: r.registered_address,
      sicCodes: r.sic_codes ?? [],
    },
    answers: {
      tradingName: r.trading_name,
      website: r.website,
      monthlyVolumeBand: r.monthly_volume_band,
      purpose: r.purpose,
    },
    applicantIsDirector: r.applicant_is_director,
    people,
    peopleProgress: { required: progress.required, verified: progress.verified },
    submittedAt: r.submitted_at?.toISOString() ?? null,
    decisionDueAt: r.decision_due_at?.toISOString() ?? null,
  };
}

export interface BusinessAnswers {
  readonly tradingName: string | null;
  readonly website: string | null;
  readonly monthlyVolumeBand: (typeof MONTHLY_VOLUME_BANDS)[number];
  readonly purpose: (typeof BUSINESS_PURPOSES)[number];
}

/** PUT /v1/me/business/{id}/details (B01 lower half, C4-02). Only while the business may edit. */
export async function updateAnswers(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  businessId: string,
  answers: BusinessAnswers,
): Promise<void> {
  const { rows } = await sql<{ status: KybApplicationStatus }>`
    select status from customer.business_application
    where business_customer_id = ${businessId} for update`.execute(trx);
  const status = rows[0]?.status;
  if (!status) throw new AppError('NOT_FOUND');
  if (!customerKybView(status).editable) throw new AppError('INVALID_STATE_TRANSITION');
  await sql`
    update customer.business set trading_name = ${answers.tradingName}, website = ${answers.website},
      monthly_volume_band = ${answers.monthlyVolumeBand}, purpose = ${answers.purpose}
    where customer_id = ${businessId}`.execute(trx);
  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action: 'business.details.update',
    targetType: 'business',
    targetId: businessId,
    after: answers,
  });
}
