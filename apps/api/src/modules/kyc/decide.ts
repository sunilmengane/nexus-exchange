// story: C3-01 · BR-KYC-06, BR-KYC-07, BR-KYC-09 · P9-04 · 07 §0, §5, §6 · rules 3, 9, 10, 12 · The
// automatic decision on a submitted applicant, in the worker (app_platform: the cross-tenant person
// identity, G-09). Triggered by kyc_applicant.submitted (the customer submitted) and
// kyc_applicant.decision_due (the provider's result came for a submitted applicant); both arrive
// whatever came first, and only the one that finds SUBMITTED with a result decides:
//   1. decisionInput: the applicant, its customer's name and country (one short transaction);
//   2. outside any transaction, the person is screened (ScreeningPort, our reference
//      KYC-{applicantId}) and the ID document number is read from the provider;
//   3. decideAutomatically: re-reads everything under lock, re-checks BR-KYC-08, links the person
//      identity (BR-KYC-09, OQ-107), counts the failed attempts (BR-KYC-07: one per provider
//      review) and applies decideKyc (BR-KYC-06): the applicant's and the customer's moves (state
//      machines, history, outbox), and on approval tier T1 with a kyc.tier_change row.
// C3-04 (OQ-224): a case a person has looked at (a review step, an information request) comes
// here too when the provider answered again: screened and linked the same way, then PENDING_REVIEW.
// Rule 12: the tenant's audit event holds the outcome only; the screening answer and any MLRO
// referral go to the platform audit log, which tenant staff never read.
import { AppError, decideKyc, isAdult, type KycDecision } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { recordAudit, recordPlatformAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import {
  advanceCustomer,
  customerKycFacts,
  kycProfile,
  linkPersonIdentity,
  setKycTier,
} from '../customers';
import type { KycIdDocument } from '../integrations';
import { readSetting } from '../platform-settings';
import type { PersonIdentityHasher, TenantKeys } from '../../security';
import { lockApplicant, moveApplicant, personHasLooked } from './applicants';
import type { KycDecide } from './webhook';

const META: AuditRequestMeta = { requestId: 'kyc-decision', ip: null, userAgent: null };

export const KYC_DECISION_EVENTS = ['kyc_applicant.submitted', 'kyc_applicant.decision_due'];

/** The webhook's decide step in the worker: the decision itself runs as its own job. */
export const queueKycDecision: KycDecide = async (trx, ctx, applicantId) => {
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${ctx.tenantId}, 'kyc_applicant', ${applicantId}, 'kyc_applicant.decision_due',
            ${JSON.stringify({ applicantId })}::jsonb)`.execute(trx);
};

export interface DecisionInput {
  readonly applicantId: string;
  readonly tenantId: string;
  readonly customerId: string;
  readonly providerApplicantId: string | null;
  /** For screening only; never logged. */
  readonly name: string;
  readonly country: string;
}

/** Null when there is nothing to decide (not SUBMITTED, no result yet, not a customer). */
export async function decisionInput(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  applicantId: string,
): Promise<DecisionInput | null> {
  const a = await lockApplicant(trx, applicantId);
  if (!a || a.status !== 'SUBMITTED' || !a.result || a.subjectType !== 'CUSTOMER') return null;
  const profile = await kycProfile(trx, keys, a.subjectId);
  const facts = await customerKycFacts(trx, a.subjectId);
  if (!profile.personal || !facts) return null;
  return {
    applicantId,
    tenantId: a.tenantId,
    customerId: a.subjectId,
    providerApplicantId: a.providerApplicantId,
    name: `${profile.personal.firstName} ${profile.personal.lastName}`,
    country: facts.residenceCountry ?? 'ZZ',
  };
}

const CUSTOMER_EVENT = {
  ACTIVE: 'customer.activated',
  KYC_IN_PROGRESS: 'customer.kyc_returned',
  REJECTED: 'customer.rejected',
} as const;

/**
 * Decides one submitted applicant (BR-KYC-06/07/09) in `trx`. `screening` is the person's screening
 * made just before. Returns the decision, or null when the applicant was no longer waiting for one.
 */
export async function decideAutomatically(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  applicantId: string,
  deps: {
    screening: 'CLEAR' | 'POTENTIAL_MATCH';
    /** The document the provider read (restricted PII: hashed here, never stored). */
    idDocument: KycIdDocument | null;
    keys: TenantKeys;
    hasher: PersonIdentityHasher;
    /** BR-KYC-08: the countries the tenant sends from now. */
    sendingCountries: readonly string[];
    /** London date (YYYY-MM-DD). */
    today: string;
  },
): Promise<KycDecision | null> {
  const applicant = await lockApplicant(trx, applicantId);
  if (!applicant || applicant.status !== 'SUBMITTED' || !applicant.result) return null;
  if (applicant.subjectType !== 'CUSTOMER') return null;
  const customerId = applicant.subjectId;
  const facts = await customerKycFacts(trx, customerId, { forUpdate: true });
  const profile = await kycProfile(trx, deps.keys, customerId);
  if (!facts || !profile.personal) throw new AppError('NOT_FOUND');

  const link = await linkPersonIdentity(trx, customerId, {
    nameDob: deps.hasher.nameDob(profile.personal),
    docNumber: deps.idDocument ? deps.hasher.docNumber(deps.idDocument) : null,
  });
  // One attempt per provider review (provider_ref is the review id, OQ-210), across applicants.
  const { rows } = await sql<{ n: number }>`
    select count(distinct (c.applicant_id, c.provider_ref))::int as n
    from kyc.check c join kyc.applicant a on a.id = c.applicant_id
    where a.subject_type = 'CUSTOMER' and a.subject_id = ${customerId}
      and c.check_type = 'IDENTITY' and c.result = 'RED'`.execute(trx);
  const decision = decideKyc({
    answer: applicant.result,
    screening: deps.screening,
    // OQ-216: no risk engine yet; a customer without a band is LOW until P8 scores them.
    riskBand: facts.riskBand ?? 'LOW',
    autoApprove: await readSetting(trx, 'kyc.auto'),
    failedAttempts: rows[0]?.n ?? 0,
    maxAttempts: await readSetting(trx, 'kyc.max_attempts'),
    duplicateForMlro: link.referral !== null,
    eligible:
      isAdult(profile.personal.dob, deps.today) &&
      facts.residenceCountry !== null &&
      deps.sendingCountries.includes(facts.residenceCountry),
    // C3-04 (OQ-224): a redone ID check is screened and linked like a first one (above), but a
    // case a person has looked at is decided by a person.
    personDecides: await personHasLooked(trx, applicantId),
  });

  const moved = await moveApplicant(trx, ctx, applicant, decision.applicant);
  // T4-01: the reviewer sees the screening answer next to the provider's labels (staff only).
  await sql`update kyc.applicant set screening = ${deps.screening},
              mlro_referral = coalesce(${link.referral}, mlro_referral), version = version + 1
            where id = ${applicantId} and version = ${moved.version}`.execute(trx);
  if (decision.customer !== facts.status) {
    const to = decision.customer as keyof typeof CUSTOMER_EVENT;
    await advanceCustomer(trx, ctx, customerId, CUSTOMER_EVENT[to], to, null);
  }
  if (decision.customer === 'ACTIVE') {
    const from = facts.kycTier === 'BUSINESS' ? null : facts.kycTier;
    if (from !== 'T1') {
      await setKycTier(trx, customerId, facts.kycTier, 'T1');
      await sql`
        insert into kyc.tier_change (tenant_id, customer_id, from_tier, to_tier, reason, applicant_id)
        values (${ctx.tenantId}, ${customerId}, ${from}, 'T1', 'KYC_AUTO_APPROVED', ${applicantId})`.execute(
        trx,
      );
    }
  }
  await recordAudit(trx as Transaction<AuditDb>, ctx, META, {
    action: 'kyc.decision.auto',
    targetType: 'kyc_applicant',
    targetId: applicantId,
    after: { applicant: decision.applicant, customer: decision.customer },
  });
  // Rule 12: what only Compliance may read, in the platform log (tenant_id null).
  await recordPlatformAudit(
    trx as Transaction<AuditDb>,
    { actorType: 'SYSTEM', actorId: null },
    META,
    {
      action: 'kyc.decision.compliance',
      targetType: 'kyc_applicant',
      targetId: applicantId,
      after: { tenantId: ctx.tenantId, screening: deps.screening, mlroReferral: link.referral },
    },
  );
  return decision;
}
