// story: C4-01 · P11-02 (mock scenarios) · rule 9 · 19 · Offline company registry. FAKE companies and
// people only. Scenarios:
//   12873456 -> an active Ltd with one director who owns 60% and a second owner with 40%
//   OC401234 -> an active LLP with two members
//   09999999 -> a dissolved Ltd (blocked, C4-01)
//   SC777777 -> an active PLC (company type not supported at launch, BR-KYB-06)
//   anything else -> not found
import type {
  CompanyRegistryPort,
  RegistryCompany,
  RegistrySearchHit,
} from '../ports/company-registry';

const COMPANIES: readonly RegistryCompany[] = [
  {
    registrationNumber: '12873456',
    country: 'GB',
    legalName: 'ADEBAYO FOODS LTD',
    companyType: 'LTD',
    companyStatus: 'ACTIVE',
    incorporatedOn: '2019-03-14',
    registeredAddress: {
      line1: 'Unit 4, Thames Road',
      town: 'London',
      postcode: 'E16 2EZ',
      country: 'GB',
    },
    sicCodes: ['46390'],
    officers: [
      {
        registryRef: 'off-tunde',
        firstName: 'Tunde',
        lastName: 'Adebayo',
        role: 'DIRECTOR',
        birthMonth: '1984-07',
        nationality: 'GB',
      },
    ],
    owners: [
      {
        registryRef: 'psc-tunde',
        kind: 'INDIVIDUAL',
        firstName: 'Tunde',
        lastName: 'Adebayo',
        ownershipPct: '50',
      },
      {
        registryRef: 'psc-funmi',
        kind: 'INDIVIDUAL',
        firstName: 'Funmi',
        lastName: 'Adebayo',
        ownershipPct: '25',
      },
    ],
  },
  {
    registrationNumber: 'OC401234',
    country: 'GB',
    legalName: 'LAGOS LINK LOGISTICS UK LLP',
    companyType: 'LLP',
    companyStatus: 'ACTIVE',
    incorporatedOn: '2021-06-01',
    registeredAddress: {
      line1: '9 Dock Street',
      town: 'Manchester',
      postcode: 'M1 1AA',
      country: 'GB',
    },
    sicCodes: ['52290'],
    officers: [
      {
        registryRef: 'off-kemi',
        firstName: 'Kemi',
        lastName: 'Bello',
        role: 'MEMBER',
        birthMonth: '1990-02',
        nationality: 'GB',
      },
      {
        registryRef: 'off-ifeanyi',
        firstName: 'Ifeanyi',
        lastName: 'Obi',
        role: 'MEMBER',
        birthMonth: '1988-11',
        nationality: 'NG',
      },
    ],
    owners: [
      {
        registryRef: 'psc-kemi',
        kind: 'INDIVIDUAL',
        firstName: 'Kemi',
        lastName: 'Bello',
        ownershipPct: '50',
      },
      {
        registryRef: 'psc-ifeanyi',
        kind: 'INDIVIDUAL',
        firstName: 'Ifeanyi',
        lastName: 'Obi',
        ownershipPct: '50',
      },
    ],
  },
  {
    registrationNumber: '09999999',
    country: 'GB',
    legalName: 'OLD TRADING LTD',
    companyType: 'LTD',
    companyStatus: 'DISSOLVED',
    incorporatedOn: '2015-01-20',
    registeredAddress: {
      line1: '1 High Street',
      town: 'Leeds',
      postcode: 'LS1 1AA',
      country: 'GB',
    },
    sicCodes: ['70229'],
    officers: [],
    owners: [],
  },
  {
    registrationNumber: 'SC777777',
    country: 'GB',
    legalName: 'NORTHERN HOLDINGS PLC',
    companyType: 'PLC',
    companyStatus: 'ACTIVE',
    incorporatedOn: '2010-09-09',
    registeredAddress: {
      line1: '2 George Street',
      town: 'Edinburgh',
      postcode: 'EH2 2AA',
      country: 'GB',
    },
    sicCodes: ['64209'],
    officers: [],
    owners: [],
  },
];

const hit = (c: RegistryCompany): RegistrySearchHit => ({
  registrationNumber: c.registrationNumber,
  legalName: c.legalName,
  companyStatus: c.companyStatus,
  incorporatedOn: c.incorporatedOn,
});

export function mockCompanyRegistry(): CompanyRegistryPort {
  return {
    source: 'MOCK',
    async search(country, query) {
      const q = query.trim().toUpperCase();
      if (q.length < 2) return [];
      return COMPANIES.filter(
        (c) => c.country === country && (c.registrationNumber === q || c.legalName.includes(q)),
      )
        .slice(0, 10)
        .map(hit);
    },
    async company(country, registrationNumber) {
      return (
        COMPANIES.find(
          (c) => c.country === country && c.registrationNumber === registrationNumber.toUpperCase(),
        ) ?? null
      );
    },
  };
}
