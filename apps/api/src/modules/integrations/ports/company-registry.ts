// story: C4-01, C4-10 · P9-03 · 12 (Companies House, Kyckr, Dojah CAC) · BR-KYB-08 · rule 9
// Company registry lookups are reached only through this port. The offline mock is in ../mocks; the
// Companies House adapter comes with P9-03 (credentials from Vault, 24 h cache).
import type { CompanyStatus, CompanyType } from '@nexus/core';

export interface RegistryOfficer {
  /** The registry's own id for the appointment, stable across lookups. */
  readonly registryRef: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly role: 'DIRECTOR' | 'SECRETARY' | 'MEMBER' | 'OTHER';
  /** Month and year only, as Companies House publishes it ("1984-07"). */
  readonly birthMonth: string | null;
  readonly nationality: string | null;
}

export interface RegistryOwner {
  readonly registryRef: string;
  readonly kind: 'INDIVIDUAL' | 'CORPORATE';
  readonly firstName: string;
  readonly lastName: string;
  /** Lower bound of the published band ("25", "50", "75"), as a percentage string. */
  readonly ownershipPct: string;
}

export interface RegistryCompany {
  readonly registrationNumber: string;
  readonly country: string;
  readonly legalName: string;
  readonly companyType: CompanyType;
  readonly companyStatus: CompanyStatus;
  /** ISO date. */
  readonly incorporatedOn: string;
  readonly registeredAddress: {
    readonly line1: string;
    readonly line2?: string;
    readonly town: string;
    readonly postcode: string;
    readonly country: string;
  };
  readonly sicCodes: readonly string[];
  readonly officers: readonly RegistryOfficer[];
  readonly owners: readonly RegistryOwner[];
}

export interface RegistrySearchHit {
  readonly registrationNumber: string;
  readonly legalName: string;
  readonly companyStatus: CompanyStatus;
  readonly incorporatedOn: string;
}

export interface CompanyRegistryPort {
  readonly source: 'COMPANIES_HOUSE' | 'KYCKR' | 'CAC' | 'MOCK';
  /** By name or number, at most 10 hits. */
  search(country: string, query: string): Promise<RegistrySearchHit[]>;
  /** Null when there is no such company. */
  company(country: string, registrationNumber: string): Promise<RegistryCompany | null>;
}
