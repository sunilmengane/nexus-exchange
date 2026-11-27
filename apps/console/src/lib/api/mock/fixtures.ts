// story: T1-01, T2-01, T3-01 · SAMPLE DATA ONLY (CLAUDE.md: never real personal data). People, banks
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
    tier: 'T1',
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
    joinedDaysAgo: 380,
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
