// story: T1-01, T2-01, T2-02, T3-01, T3-02 · SAMPLE DATA ONLY (CLAUDE.md: never real personal data). People, banks
// and amounts follow docs/mockups (T01–T03) so screens can be compared side by side. Raw states and
// full emails stay on this "server" side; the mock maps and masks them before anything leaves.
import type { CustomerStatus, TransferStatus } from '@nexus/core';

export const tenant = {
  slug: 'nexus',
  brandName: 'Nexus Exchange',
  corridorsSummary: 'UK and EU to Nigeria',
} as const;

export const staff = { name: 'Grace Eke', role: 'ADMIN' } as const;

export const C = {
  tunde: 'c1000000-0000-4000-8000-000000000001',
  ada: 'c1000000-0000-4000-8000-000000000002',
  femi: 'c1000000-0000-4000-8000-000000000003',
  kemi: 'c1000000-0000-4000-8000-000000000004',
  okon: 'c1000000-0000-4000-8000-000000000005',
  daniel: 'c1000000-0000-4000-8000-000000000006',
  chioma: 'c1000000-0000-4000-8000-000000000007',
  grace: 'c1000000-0000-4000-8000-000000000008',
  samuel: 'c1000000-0000-4000-8000-000000000009',
  tobi: 'c1000000-0000-4000-8000-000000000010',
  musa: 'c1000000-0000-4000-8000-000000000011',
} as const;

export interface CustomerFixture {
  id: string;
  ref: string;
  name: string;
  email: string;
  type: 'INDIVIDUAL' | 'BUSINESS';
  tier: string | null;
  status: CustomerStatus;
  riskBand: 'LOW' | 'MEDIUM' | 'HIGH' | null;
  sentLifetimeMinor: string;
  joinedDaysAgo: number;
}

export const customers: readonly CustomerFixture[] = [
  {
    id: C.tunde,
    ref: 'CUS-20418',
    name: 'Tunde Adebayo',
    email: 'tunde.a@mail.co.uk',
    type: 'INDIVIDUAL',
    tier: 'T2',
    status: 'ACTIVE',
    riskBand: 'LOW',
    sentLifetimeMinor: '1428000',
    joinedDaysAgo: 260,
  },
  {
    id: C.ada,
    ref: 'CUS-20577',
    name: 'Ada Okoro',
    email: 'ada.o@mail.co.uk',
    type: 'INDIVIDUAL',
    tier: 'T2',
    status: 'ACTIVE',
    riskBand: 'LOW',
    sentLifetimeMinor: '641000',
    joinedDaysAgo: 170,
  },
  {
    id: C.femi,
    ref: 'CUS-21032',
    name: 'Femi Johnson',
    email: 'femi.j@mail.co.uk',
    type: 'INDIVIDUAL',
    tier: 'T2',
    status: 'ACTIVE',
    riskBand: 'MEDIUM',
    sentLifetimeMinor: '2295000',
    joinedDaysAgo: 320,
  },
  {
    id: C.kemi,
    ref: 'CUS-21877',
    name: 'Kemi Alade',
    email: 'kemi.a@mail.co.uk',
    type: 'INDIVIDUAL',
    tier: 'T1',
    status: 'KYC_PENDING_REVIEW',
    riskBand: null,
    sentLifetimeMinor: '0',
    joinedDaysAgo: 0,
  },
  {
    id: C.okon,
    ref: 'BUS-00412',
    name: 'Okon Ventures Ltd',
    email: 'ops@company.co.uk',
    type: 'BUSINESS',
    tier: 'B2',
    status: 'ACTIVE',
    riskBand: 'MEDIUM',
    sentLifetimeMinor: '21230000',
    joinedDaysAgo: 290,
  },
  {
    id: C.daniel,
    ref: 'CUS-22003',
    name: 'Daniel Etim',
    email: 'daniel.e@mail.co.uk',
    type: 'INDIVIDUAL',
    tier: null,
    status: 'KYC_IN_PROGRESS',
    riskBand: null,
    sentLifetimeMinor: '0',
    joinedDaysAgo: 0,
  },
  {
    id: C.chioma,
    ref: 'CUS-19620',
    name: 'Chioma Obi',
    email: 'chioma.o@mail.co.uk',
    type: 'INDIVIDUAL',
    tier: 'T2',
    status: 'RESTRICTED',
    riskBand: 'LOW',
    sentLifetimeMinor: '987000',
    joinedDaysAgo: 350,
  },
  {
    id: C.grace,
    ref: 'CUS-20991',
    name: 'Grace Nwosu',
    email: 'grace.n@mail.co.uk',
    type: 'INDIVIDUAL',
    tier: 'T1',
    status: 'ACTIVE',
    riskBand: 'LOW',
    sentLifetimeMinor: '312000',
    joinedDaysAgo: 95,
  },
  {
    id: C.samuel,
    ref: 'CUS-20810',
    name: 'Samuel Eze',
    email: 'samuel.e@mail.co.uk',
    type: 'INDIVIDUAL',
    tier: 'T2',
    status: 'ACTIVE',
    riskBand: 'LOW',
    sentLifetimeMinor: '1104000',
    joinedDaysAgo: 140,
  },
  {
    id: C.tobi,
    ref: 'CUS-20134',
    name: 'Tobi Oladipo',
    email: 'tobi.o@mail.co.uk',
    type: 'INDIVIDUAL',
    tier: 'T1',
    status: 'ACTIVE',
    riskBand: 'LOW',
    sentLifetimeMinor: '258000',
    joinedDaysAgo: 210,
  },
  {
    id: C.musa,
    ref: 'CUS-20356',
    name: 'Musa Ibrahim',
    email: 'musa.i@mail.co.uk',
    type: 'INDIVIDUAL',
    tier: 'T2',
    status: 'ACTIVE',
    riskBand: 'LOW',
    sentLifetimeMinor: '1690000',
    joinedDaysAgo: 230,
  },
];

export interface TransferFixture {
  id: string;
  refSuffix: string;
  customerId: string;
  recipient: { name: string; bankName: string };
  sendMinor: string;
  receiveMinor: string;
  payInMethod: 'OPEN_BANKING' | 'CARD' | 'BANK_TRANSFER' | 'WALLET';
  status: TransferStatus;
  minutesAgo: number;
}

const t = (
  n: number,
  refSuffix: string,
  customerId: string,
  recipient: [string, string],
  sendMinor: string,
  receiveMinor: string,
  payInMethod: TransferFixture['payInMethod'],
  status: TransferStatus,
  minutesAgo: number,
): TransferFixture => ({
  id: `d1000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  refSuffix,
  customerId,
  recipient: { name: recipient[0], bankName: recipient[1] },
  sendMinor,
  receiveMinor,
  payInMethod,
  status,
  minutesAgo,
});

/** £ × 1,937.12 = ₦ for every row (BR-MN-03 floor), matching the T02 mockup. */
export const transfers: readonly TransferFixture[] = [
  t(
    1,
    '48213A',
    C.tunde,
    ['Ngozi Adeyemi', 'Access Bank'],
    '30000',
    '58113600',
    'OPEN_BANKING',
    'PAYOUT_SUBMITTED',
    25,
  ),
  t(
    2,
    '48211B',
    C.ada,
    ['Chidi Okoro', 'GTBank'],
    '125000',
    '242140000',
    'OPEN_BANKING',
    'COMPLETED',
    39,
  ),
  t(
    3,
    '48208C',
    C.femi,
    ['Bola Johnson', 'Zenith Bank'],
    '240000',
    '464908800',
    'CARD',
    'ON_HOLD',
    56,
  ),
  t(
    4,
    '48190D',
    C.tunde,
    ['Chinedu Okafor', 'GTBank'],
    '15000',
    '29056800',
    'OPEN_BANKING',
    'PAYOUT_FAILED',
    312,
  ),
  t(
    5,
    '48187E',
    C.okon,
    ['Lagos Textiles', 'UBA'],
    '1850000',
    '3583672000',
    'BANK_TRANSFER',
    'COMPLETED',
    325,
  ),
  t(6, '48176F', C.grace, ['Ifeoma Nwosu', 'Opay'], '8000', '15496960', 'WALLET', 'COMPLETED', 347),
  t(7, '48170G', C.kemi, ['Seyi Alade', 'Kuda'], '50000', '96856000', 'CARD', 'SCREENING', 366),
  t(
    8,
    '48151H',
    C.ada,
    ['Chidi Okoro', 'GTBank'],
    '60000',
    '116227200',
    'OPEN_BANKING',
    'AWAITING_PAYMENT',
    977,
  ),
  t(
    9,
    '48122J',
    C.samuel,
    ['Amaka Eze', 'Zenith Bank'],
    '22000',
    '42616640',
    'OPEN_BANKING',
    'COMPLETED',
    1123,
  ),
  t(
    10,
    '48097K',
    C.tobi,
    ['Musa Bello', 'First Bank'],
    '12000',
    '23245440',
    'CARD',
    'REFUNDED',
    1342,
  ),
  t(
    11,
    '48080L',
    C.chioma,
    ['Uche Obi', 'Access Bank'],
    '90000',
    '174340800',
    'OPEN_BANKING',
    'COMPLETED',
    1557,
  ),
  t(
    12,
    '48061M',
    C.musa,
    ['Hauwa Ibrahim', 'Moniepoint'],
    '35000',
    '67799200',
    'WALLET',
    'COMPLETED',
    1695,
  ),
];

export interface TransferDetailFixture {
  /** £2.40 under £1,000, free from £1,000 (sample pricing, like the T02 mockup). */
  feeMinor: string;
  /** 40 bps tenant margin on the send amount (sample; the real figure comes from the ledger). */
  tenantRevenueMinor: string;
  accountLast4: string;
  /** Masked pay-in instrument as the payment provider reports it; null for wallet payments. */
  instrument: string | null;
  /** Compliance case for a held transfer (sample reference). */
  caseRef?: string;
  /** What the payout partner said when it rejected the payout (sample). */
  partnerMessage?: string;
}

/** Detail for each transfer above, in the same order (T3-02). */
export const transferDetails: readonly TransferDetailFixture[] = [
  { feeMinor: '240', tenantRevenueMinor: '120', accountLast4: '3456', instrument: 'Barclays' },
  { feeMinor: '0', tenantRevenueMinor: '500', accountLast4: '1190', instrument: 'Monzo' },
  {
    feeMinor: '0',
    tenantRevenueMinor: '960',
    accountLast4: '6021',
    instrument: 'Visa ••4410',
    caseRef: 'CASE-7781',
  },
  {
    feeMinor: '240',
    tenantRevenueMinor: '60',
    accountLast4: '7781',
    instrument: 'Barclays',
    partnerMessage: 'Account closed (code 04)',
  },
  { feeMinor: '0', tenantRevenueMinor: '7400', accountLast4: '0934', instrument: 'Lloyds' },
  { feeMinor: '240', tenantRevenueMinor: '32', accountLast4: '5518', instrument: null },
  { feeMinor: '240', tenantRevenueMinor: '200', accountLast4: '2276', instrument: 'Visa ••0087' },
  { feeMinor: '240', tenantRevenueMinor: '240', accountLast4: '1190', instrument: 'Monzo' },
  { feeMinor: '240', tenantRevenueMinor: '88', accountLast4: '4402', instrument: 'NatWest' },
  {
    feeMinor: '240',
    tenantRevenueMinor: '48',
    accountLast4: '8813',
    instrument: 'Mastercard ••2291',
    partnerMessage: 'Invalid account number (code 07)',
  },
  { feeMinor: '240', tenantRevenueMinor: '360', accountLast4: '6650', instrument: 'HSBC' },
  { feeMinor: '240', tenantRevenueMinor: '140', accountLast4: '3307', instrument: null },
];

/** Sample customer rate behind every receive amount above (BR-MN-03 floor). */
export const sampleCustomerRate = '1937.12';
export const sampleTenantMarginBps = 40;
export const samplePayoutPartner = 'Paystack';

/**
 * Tier limits from 06 §6.1 / 25 (`kyc.tier1`, `kyc.tier2`, `limits.biz_monthly`): placeholders for
 * the MLRO (OQ-27). Rolling 30 and 365 days, minor units; null = set per approval.
 */
export const tierLimits: Readonly<Record<string, { days30: string; days365: string | null }>> = {
  T1: { days30: '100000', days365: '1200000' },
  T2: { days30: '1500000', days365: '10000000' },
  T3: { days30: '6000000', days365: '50000000' },
  B2: { days30: '6000000', days365: null },
};

export interface DeviceFixture {
  kind: 'APP' | 'WEB';
  name: string;
  appVersion: string | null;
  trusted: boolean;
  lastSeenMinutesAgo: number;
  city: string | null;
}

export interface CustomerDetailFixture {
  phone: { countryCode: string; last4: string };
  birthYear: number | null;
  /** Street and town only; the house number and postcode stay on the server (rule 11). */
  street: string | null;
  nationalities: readonly string[];
  occupation: string | null;
  tierReviewedDaysAgo: number | null;
  /** Delivered transfers, lifetime (sample ledger figure behind `sentLifetimeMinor`). */
  transferCount: number;
  lastActiveMinutesAgo: number | null;
  openTickets: number;
  devices: readonly DeviceFixture[];
}

const app = (lastSeenMinutesAgo: number, city = 'London'): DeviceFixture => ({
  kind: 'APP',
  name: 'iPhone 15',
  appVersion: '2.4.1',
  trusted: true,
  lastSeenMinutesAgo,
  city,
});
const web = (lastSeenMinutesAgo: number, city = 'London'): DeviceFixture => ({
  kind: 'WEB',
  name: 'Chrome on Mac',
  appVersion: null,
  trusted: false,
  lastSeenMinutesAgo,
  city,
});
const person = (
  last4: string,
  birthYear: number | null,
  street: string | null,
  nationalities: readonly string[],
  occupation: string | null,
  tierReviewedDaysAgo: number | null,
  transferCount: number,
  lastActiveMinutesAgo: number | null,
  openTickets: number,
  devices: readonly DeviceFixture[],
): CustomerDetailFixture => ({
  phone: { countryCode: '+44', last4 },
  birthYear,
  street,
  nationalities,
  occupation,
  tierReviewedDaysAgo,
  transferCount,
  lastActiveMinutesAgo,
  openTickets,
  devices,
});

/** T04 detail per customer (sample, like the mockup's Tunde Adebayo). */
export const customerDetails: Readonly<Record<string, CustomerDetailFixture>> = {
  [C.tunde]: person(
    '4471',
    1991,
    'Kings Road, London',
    ['GB', 'NG'],
    'Civil engineer',
    84,
    52,
    25,
    1,
    [app(25), web(12_960)],
  ),
  [C.ada]: person('2190', 1988, 'Mile End Road, London', ['GB'], 'Pharmacist', 60, 21, 39, 0, [
    app(39),
  ]),
  [C.femi]: person(
    '8834',
    1979,
    'Deansgate, Manchester',
    ['NG'],
    'Software developer',
    200,
    64,
    56,
    0,
    [web(56, 'Manchester')],
  ),
  [C.kemi]: person('6612', 1996, 'High Street, Croydon', ['GB', 'NG'], 'Nurse', null, 0, 366, 0, [
    app(366),
  ]),
  [C.okon]: person('3001', null, null, [], null, 120, 37, 325, 0, [web(325)]),
  [C.daniel]: person('7745', null, null, [], null, null, 0, 1_440, 0, [app(1_440, 'Leeds')]),
  [C.chioma]: person(
    '5129',
    1985,
    'Broad Street, Birmingham',
    ['GB'],
    'Accountant',
    300,
    33,
    1_557,
    0,
    [app(1_557, 'Birmingham')],
  ),
  [C.grace]: person('9020', 1993, 'Old Kent Road, London', ['NG'], 'Teacher', 95, 14, 347, 0, [
    app(347),
  ]),
  [C.samuel]: person('4418', 1990, 'Queen Street, Cardiff', ['GB'], 'Engineer', 140, 29, 1_123, 0, [
    web(1_123, 'Cardiff'),
  ]),
  [C.tobi]: person(
    '1176',
    1999,
    'London Road, Leicester',
    ['GB', 'NG'],
    'Student',
    210,
    18,
    1_342,
    0,
    [app(1_342, 'Leicester')],
  ),
  [C.musa]: person('6603', 1983, 'Bold Street, Liverpool', ['NG'], 'Doctor', 180, 41, 1_695, 0, [
    app(1_695, 'Liverpool'),
  ]),
};

/** Sample aggregates for the dashboard (the real ones come from the ledger, T1-05). */
export const dashboard = {
  TODAY: {
    volume: ['5240000', '4810000'],
    transfers: [182, 171],
    revenue: ['78600', '71400'],
    newCustomers: [26, 22],
    successBps: [9890, 9870],
  },
  LAST_7_DAYS: {
    volume: ['34200000', '31800000'],
    transfers: [1118, 1046],
    revenue: ['513000', '470100'],
    newCustomers: [161, 149],
    successBps: [9870, 9850],
  },
  MONTH_TO_DATE: {
    volume: ['141000000', '126118000'],
    transfers: [4602, 4198],
    revenue: ['2115000', '1881673'],
    newCustomers: [674, 624],
    successBps: [9860, 9820],
  },
} as const;

/** Sample support figures until the support module exists (T7/T8). */
export const supportAttention = {
  ticketsNearDeadline: { count: 2, minutes: 38 },
  complaintsDue: { count: 1, businessDaysLeft: 9 },
} as const;
