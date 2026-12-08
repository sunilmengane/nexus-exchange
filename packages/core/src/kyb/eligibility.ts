// story: C4-01, C4-10, C4-11 · BR-KYB-06, BR-KYB-07, BR-KYB-09
// Who can open a business account, and which people must verify their own ID. No I/O: the
// eligible company types come from configuration (BR-KYB-06 [CONFIG], OQ-46), registry data from
// the registry port.
import Decimal from 'decimal.js';

/** Company forms, normalised from the registry (Companies House "type"). */
export const COMPANY_TYPES = ['LTD', 'LLP', 'PLC', 'SOLE_TRADER', 'PARTNERSHIP', 'OTHER'] as const;
export type CompanyType = (typeof COMPANY_TYPES)[number];

/** Registry status, normalised. Only ACTIVE companies can apply (C4-01: dissolved/struck-off block). */
export const COMPANY_STATUSES = [
  'ACTIVE',
  'DISSOLVED',
  'LIQUIDATION',
  'ADMINISTRATION',
  'STRUCK_OFF',
  'OTHER',
] as const;
export type CompanyStatus = (typeof COMPANY_STATUSES)[number];

/** BR-KYB-06 at launch: UK private limited companies and LLPs. */
export const DEFAULT_ELIGIBLE_COMPANY_TYPES: readonly CompanyType[] = ['LTD', 'LLP'];

export type IneligibleReason =
  'COMPANY_TYPE_NOT_SUPPORTED' | 'COMPANY_NOT_ACTIVE' | 'APPLICANT_NOT_AUTHORISED';

export interface EligibilityInput {
  readonly companyType: CompanyType;
  readonly companyStatus: CompanyStatus;
  /** The applicant is a registered director (officer) of the company. */
  readonly applicantIsDirector: boolean;
  /** A signed letter of authority has been uploaded (BR-KYB-07), for a non-director applicant. */
  readonly hasLetterOfAuthority: boolean;
}

/**
 * Everything that stops this application, in a stable order (empty when eligible). These are
 * customer-safe: they describe the company and the applicant, never a compliance outcome.
 */
export function kybIneligibleReasons(
  input: EligibilityInput,
  eligibleTypes: readonly CompanyType[] = DEFAULT_ELIGIBLE_COMPANY_TYPES,
): IneligibleReason[] {
  const reasons: IneligibleReason[] = [];
  if (!eligibleTypes.includes(input.companyType)) reasons.push('COMPANY_TYPE_NOT_SUPPORTED');
  if (input.companyStatus !== 'ACTIVE') reasons.push('COMPANY_NOT_ACTIVE');
  if (!input.applicantIsDirector && !input.hasLetterOfAuthority) {
    reasons.push('APPLICANT_NOT_AUTHORISED');
  }
  return reasons;
}

/** BR-KYB-09: owners of this share or more must be identified and verify themselves. */
export const SIGNIFICANT_OWNERSHIP_PCT = '25';

const PCT = /^(100(\.0{1,2})?|[0-9]{1,2}(\.[0-9]{1,2})?)$/;

/** True for an ownership percentage ("0".."100", at most 2 decimals, like numeric(5,2)). */
export function isOwnershipPct(value: string): boolean {
  return PCT.test(value);
}

/** Ownership at or above 25% (exact decimal compare, never floats). */
export function isSignificantOwner(ownershipPct: string | null): boolean {
  if (ownershipPct === null || !isOwnershipPct(ownershipPct)) return false;
  return new Decimal(ownershipPct).gte(SIGNIFICANT_OWNERSHIP_PCT);
}

export type PartyVerification = 'NOT_STARTED' | 'INVITED' | 'IN_PROGRESS' | 'VERIFIED' | 'FAILED';

export interface KybParty {
  readonly id: string;
  readonly isDirector: boolean;
  readonly ownershipPct: string | null;
  readonly verification: PartyVerification;
}

/** BR-KYB-09: every director and every owner of 25% or more. */
export function mustVerify(party: KybParty): boolean {
  return party.isDirector || isSignificantOwner(party.ownershipPct);
}

export interface PeopleProgress {
  readonly required: number;
  readonly verified: number;
  /** Ids of the people who still have to verify, in input order. */
  readonly outstanding: readonly string[];
}

/** B02 progress tracker and the PARTIES_PENDING guard (07 §6). */
export function peopleProgress(parties: readonly KybParty[]): PeopleProgress {
  const required = parties.filter(mustVerify);
  const outstanding = required.filter((p) => p.verification !== 'VERIFIED').map((p) => p.id);
  return {
    required: required.length,
    verified: required.length - outstanding.length,
    outstanding,
  };
}

/**
 * Declared ownership of all listed owners must not exceed 100% (T11 "Owners over 25% declared").
 * Returns the total as a 2-decimal string.
 */
export function totalOwnershipPct(parties: readonly KybParty[]): string {
  return parties
    .reduce(
      (sum, p) =>
        p.ownershipPct && isOwnershipPct(p.ownershipPct) ? sum.plus(p.ownershipPct) : sum,
      new Decimal(0),
    )
    .toFixed(2);
}
