// story: C3-01 · screens M05–M07 · 11 §3.2 (/customer/kyc) · 07 §5, §6 · BR-KYC-08 · rules 3, 11, 12
// The customer's KYC wizard: personal details, address and purpose (saved per step so it resumes on
// any device, C3-01 AC1), the provider's SDK for the ID document and selfie, then submit.
//  - The first step saved starts the applicant and moves the customer REGISTERED -> KYC_IN_PROGRESS.
//  - Submit moves the applicant IN_PROGRESS -> SUBMITTED and the customer to KYC_PENDING_REVIEW; the
//    worker then decides (decide.ts), when the provider's result is in.
//  - After an information request for a new ID check (C3-04, OQ-220) submit works from
//    INFO_REQUESTED too, once the documents asked for are in and the provider answered after the
//    request; its ID check tasks are then done.
// The customer sees only the statuses of customerKycStatus (never a provider label, C3-01 AC4).
// Details are stored encrypted by the customers module (ADR-016).
import {
  AppError,
  customerKycStatus,
  isAdult,
  needsPreviousAddress,
  type CustomerKycStatus,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import {
  advanceCustomer,
  customerKycFacts,
  kycProfile,
  saveAddressDetails,
  savePersonalDetails,
  savePurposeDetails,
  type AddressDetails,
  type KycProfile,
  type PersonalDetails,
  type PurposeDetails,
} from '../customers';
import type { KycPort } from '../integrations';
import type { TenantKeys } from '../../security';
import {
  applicantFor,
  moveApplicant,
  registerWithProvider,
  startApplicant,
  type Applicant,
} from './applicants';
import { completeIdCheckTasks, openIdChecks, openTasks, openUploads, type KycTask } from './tasks';

export type KycStepKey = 'personal' | 'address' | 'purpose';

export interface KycOverview {
  readonly status: CustomerKycStatus;
  /** C3-01: the personal ID check is this customer's next thing to do (the website sends them to it). */
  readonly required: boolean;
  /** The customer may send money (ACTIVE); otherwise Send is closed (M07). */
  readonly canSend: boolean;
  /** OQ-177: the ID check's photos are with the provider, its answer not in yet. */
  readonly awaitingProvider: boolean;
  readonly steps: { key: KycStepKey | 'identity'; done: boolean }[];
  /** The customer's open tasks (C3-04): the document asked for, never why (rule 12). */
  readonly tasks: Pick<KycTask, 'id' | 'kind' | 'docType'>[];
  /** What the customer saved, to resume on any device (C3-01 AC1). */
  readonly saved: KycProfile;
}

/**
 * BR-KYC-07: an applicant sent back after a failed check (SUBMITTED -> IN_PROGRESS) waits for the
 * customer to take the ID check again; that is done when the provider's next result came after the
 * return (OQ-164). The customer then sees RETRY, never the provider's labels (C3-01 AC4).
 */
async function retryPending(trx: Transaction<unknown>, a: Applicant | null): Promise<boolean> {
  if (!a || a.status !== 'IN_PROGRESS') return false;
  const { rows } = await sql<{ pending: boolean }>`
    select coalesce(r.returned_at is not null
                    and (a.result_at is null or a.result_at <= r.returned_at), false) as pending
    from kyc.applicant a
    cross join lateral (
      select max(h.at) as returned_at from kyc.applicant_history h
      where h.applicant_id = a.id and h.from_status = 'SUBMITTED' and h.to_status = 'IN_PROGRESS'
    ) r
    where a.id = ${a.id}`.execute(trx);
  return rows[0]?.pending ?? false;
}

/** The provider answered after the applicant was asked for more (C3-04). */
async function answeredSinceRequest(trx: Transaction<unknown>, applicantId: string) {
  const { rows } = await sql<{ answered: boolean }>`
    select coalesce(a.result_at > (select max(h.at) from kyc.applicant_history h
                                   where h.applicant_id = a.id and h.to_status = 'INFO_REQUESTED'),
                    false) as answered
    from kyc.applicant a where a.id = ${applicantId}`.execute(trx);
  return rows[0]?.answered ?? false;
}

/**
 * The ID check is done once the provider has the photos and has answered for this attempt, not when
 * the SDK merely opened: a customer who leaves mid-way resumes at the ID check (OQ-177). Read from
 * `result_at`, which a customer's session may read (the result itself it may not, rule 12). No retry
 * may be waiting.
 */
async function providerAnswered(trx: Transaction<unknown>, a: Applicant): Promise<boolean> {
  const { rows } = await sql<{ answered: boolean }>`
    select result_at is not null as answered from kyc.applicant where id = ${a.id}`.execute(trx);
  return rows[0]?.answered ?? false;
}

async function identityDone(
  trx: Transaction<unknown>,
  a: Applicant | null,
  retry: boolean,
): Promise<boolean> {
  if (!a || a.providerApplicantId === null || retry) return false;
  return providerAnswered(trx, a);
}

/**
 * The latest attempt is with the provider (an SDK token was issued for it, no answer yet, no retry
 * waiting): the website resumes on the capture page and keeps asking, rather than start a new
 * attempt (OQ-177).
 */
async function awaitingProvider(
  trx: Transaction<unknown>,
  a: Applicant | null,
  retry: boolean,
): Promise<boolean> {
  if (!a || a.status !== 'IN_PROGRESS' || a.providerApplicantId === null || retry) return false;
  return !(await providerAnswered(trx, a));
}

export async function kycOverview(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  ctx: TenantContext,
  customerId: string,
): Promise<KycOverview> {
  const applicant = await applicantFor(trx, ctx, customerId);
  const saved = await kycProfile(trx, keys, customerId);
  const facts = await customerKycFacts(trx, customerId);
  if (!facts) throw new AppError('NOT_FOUND');
  const retry = await retryPending(trx, applicant);
  // Only the status reaches the customer; the result only tells a pending retry apart. A customer
  // verified before this wizard existed (no applicant, already ACTIVE) is APPROVED.
  const status =
    !applicant && facts.status === 'ACTIVE'
      ? 'APPROVED'
      : customerKycStatus(applicant && { status: applicant.status, result: retry ? 'RED' : null });
  const later = status !== 'NOT_STARTED' && status !== 'IN_PROGRESS' && status !== 'RETRY';
  // C3-04: asked for a new ID check, the step is open again until the provider answers anew.
  const idCheckAgain =
    applicant?.status === 'INFO_REQUESTED' && (await openIdChecks(trx, applicant.id)) > 0;
  return {
    status,
    required:
      facts.type === 'INDIVIDUAL' &&
      (facts.status === 'REGISTERED' || facts.status === 'KYC_IN_PROGRESS'),
    canSend: facts.status === 'ACTIVE',
    awaitingProvider: await awaitingProvider(trx, applicant, retry),
    steps: [
      { key: 'personal', done: saved.personal !== null },
      { key: 'address', done: saved.address !== null },
      { key: 'purpose', done: saved.purpose !== null },
      {
        key: 'identity',
        done:
          applicant && idCheckAgain
            ? await answeredSinceRequest(trx, applicant.id)
            : later || (await identityDone(trx, applicant, retry)),
      },
    ],
    tasks: (await openTasks(trx, customerId)).map((t) => ({
      id: t.id,
      kind: t.kind,
      docType: t.docType,
    })),
    saved,
  };
}

export type KycStepInput =
  | { readonly step: 'personal'; readonly data: PersonalDetails }
  | { readonly step: 'address'; readonly data: AddressDetails }
  | { readonly step: 'purpose'; readonly data: PurposeDetails };

export interface KycStepRules {
  /** London date (YYYY-MM-DD). */
  readonly today: string;
  /** `kyc.address_history_years`. */
  readonly addressHistoryYears: number;
  /** BR-KYC-08: the countries this tenant sends money from. */
  readonly sendingCountries: readonly string[];
}

function invalid(path: string, code: string): never {
  throw new AppError('VALIDATION_FAILED', { fields: [{ path, code }] });
}

async function editableCustomer(trx: Transaction<unknown>, customerId: string) {
  const facts = await customerKycFacts(trx, customerId, { forUpdate: true });
  if (!facts) throw new AppError('NOT_FOUND');
  // Businesses verify through KYB (C4); a personal customer edits only before submitting.
  if (facts.type !== 'INDIVIDUAL') throw new AppError('FORBIDDEN');
  if (facts.status !== 'REGISTERED' && facts.status !== 'KYC_IN_PROGRESS') {
    throw new AppError('INVALID_STATE_TRANSITION');
  }
  return facts;
}

/** PUT /customer/kyc/steps/{step}, in the customer's withTenant() transaction. */
export async function saveKycStep(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  customerId: string,
  input: KycStepInput,
  rules: KycStepRules,
  provider: string,
): Promise<void> {
  const facts = await editableCustomer(trx, customerId);
  switch (input.step) {
    case 'personal':
      if (!isAdult(input.data.dob, rules.today)) invalid('dob', 'UNDER_18');
      await savePersonalDetails(trx, keys, ctx, customerId, input.data);
      break;
    case 'address': {
      const a = input.data;
      if (!rules.sendingCountries.includes(a.address.country)) {
        invalid('address.country', 'COUNTRY_NOT_SUPPORTED');
      }
      if (a.addressSince > rules.today) invalid('addressSince', 'IN_FUTURE');
      if (needsPreviousAddress(a.addressSince, rules.today, rules.addressHistoryYears)) {
        if (!a.previousAddress) invalid('previousAddress', 'REQUIRED');
      }
      await saveAddressDetails(trx, keys, customerId, {
        ...a,
        previousAddress: needsPreviousAddress(
          a.addressSince,
          rules.today,
          rules.addressHistoryYears,
        )
          ? a.previousAddress
          : null,
      });
      break;
    }
    case 'purpose':
      await savePurposeDetails(trx, customerId, input.data);
      break;
  }
  if (facts.status === 'REGISTERED') {
    await advanceCustomer(trx, ctx, customerId, 'customer.kyc_started', 'KYC_IN_PROGRESS');
  }
  await startApplicant(trx, ctx, customerId, { provider, meta });
  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action: 'kyc.step.save',
    targetType: 'customer',
    targetId: customerId,
    after: { step: input.step },
  });
}

type Run = <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;

/**
 * POST /customer/kyc/sdk-token: registers the applicant at the provider once (with the customer's
 * own name, 12 §4.5) and returns a token for the provider's SDK on the customer's device.
 */
export async function kycSdkToken(
  port: KycPort,
  run: Run,
  keysOf: (trx: Transaction<unknown>) => Promise<TenantKeys>,
  ctx: TenantContext,
  customerId: string,
): Promise<{ token: string; expiresAt: Date }> {
  const { applicant, names } = await run(async (trx) => {
    const facts = await editableCustomer(trx, customerId);
    if (facts.status !== 'KYC_IN_PROGRESS') invalid('step', 'PERSONAL_FIRST');
    const profile = await kycProfile(trx, await keysOf(trx), customerId);
    if (!profile.personal) invalid('step', 'PERSONAL_FIRST');
    const current = await applicantFor(trx, ctx, customerId);
    // C3-04: also when a reviewer asked for a new ID check (an open ID_CHECK task).
    const again = current?.status === 'INFO_REQUESTED' && (await openIdChecks(trx, current.id)) > 0;
    if (!current || (current.status !== 'IN_PROGRESS' && !again))
      throw new AppError('INVALID_STATE_TRANSITION');
    return {
      applicant: current,
      names: { firstName: profile.personal.firstName, lastName: profile.personal.lastName },
    };
  });
  const providerApplicantId = await registerWithProvider(port, run, applicant.id, names);
  return port.sdkToken(providerApplicantId, applicant.level);
}

/** POST /customer/kyc/submit: every step done; the decision follows in the worker. */
export async function submitKyc(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  customerId: string,
): Promise<void> {
  const facts = await editableCustomer(trx, customerId);
  if (facts.status !== 'KYC_IN_PROGRESS') invalid('step', 'PERSONAL_FIRST');
  const profile = await kycProfile(trx, keys, customerId);
  if (!profile.personal) invalid('step', 'PERSONAL_FIRST');
  if (!profile.address) invalid('step', 'ADDRESS_MISSING');
  if (!profile.purpose) invalid('step', 'PURPOSE_MISSING');
  const applicant = await applicantFor(trx, ctx, customerId, { forUpdate: true });
  if (!applicant || (applicant.status !== 'IN_PROGRESS' && applicant.status !== 'INFO_REQUESTED')) {
    throw new AppError('INVALID_STATE_TRANSITION');
  }
  if (applicant.status === 'INFO_REQUESTED') {
    // C3-04: the documents asked for first; and a new ID check means a provider answer after the
    // request (the answer itself is never read here, rule 12).
    if ((await openUploads(trx, applicant.id)) > 0) invalid('step', 'TASKS_OPEN');
    if (!(await answeredSinceRequest(trx, applicant.id))) invalid('step', 'IDENTITY_MISSING');
    await completeIdCheckTasks(trx, ctx, applicant.id);
  } else if (!(await identityDone(trx, applicant, await retryPending(trx, applicant)))) {
    invalid('step', 'IDENTITY_MISSING');
  }
  await moveApplicant(trx, ctx, applicant, 'SUBMITTED');
  await advanceCustomer(trx, ctx, customerId, 'customer.kyc_submitted', 'KYC_PENDING_REVIEW');
  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action: 'kyc.submit',
    targetType: 'kyc_applicant',
    targetId: applicant.id,
    after: { status: 'SUBMITTED' },
  });
}
