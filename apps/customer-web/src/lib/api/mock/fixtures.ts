// story: P19-05 · SAMPLE DATA ONLY (CLAUDE.md: never real personal data). People, banks and amounts
// follow docs/mockups (W01–W04) so screens can be compared with the mockups side by side. Values in
// wire format (11 §1: amountMinor strings, ISO instants). Raw states stay on this "server" side.
import type { RecipientStatus, TransferStatus } from '@nexus/core';

export const SAMPLE_RATE_GBP_NGN = '1937.12';
/** Sample fee from the W02 mockup; real fees come from pricing config (09 §6), never from code. */
export const SAMPLE_FEE_GBP_MINOR = '240';

export const profile = {
  id: '6a1c1f2e-8d0b-4f6e-9a51-0c2f1e7a9b10',
  firstName: 'Tunde',
  displayName: 'Tunde Adebayo',
  customerType: 'PERSONAL',
} as const;

export const limits = {
  tier: 'T2',
  period: 'ROLLING_30_DAYS',
  limit: { amountMinor: '500000', currency: 'GBP' },
  used: { amountMinor: '30000', currency: 'GBP' },
  remaining: { amountMinor: '470000', currency: 'GBP' },
  perTransfer: { amountMinor: '500000', currency: 'GBP' },
  rolling30: {
    cap: { amountMinor: '500000', currency: 'GBP' },
    used: { amountMinor: '30000', currency: 'GBP' },
    remaining: { amountMinor: '470000', currency: 'GBP' },
  },
  rolling365: {
    cap: { amountMinor: '10000000', currency: 'GBP' },
    used: { amountMinor: '30000', currency: 'GBP' },
    remaining: { amountMinor: '9970000', currency: 'GBP' },
  },
  atoCap: null,
  upgrade: { nextTier: 'T3', requirements: ['PROOF_OF_ADDRESS', 'PROOF_OF_INCOME'], request: null },
} as const;

export const wallets = [
  {
    currency: 'GBP',
    balance: { amountMinor: '482055', currency: 'GBP' },
    available: { amountMinor: '482055', currency: 'GBP' },
    reserved: { amountMinor: '0', currency: 'GBP' },
  },
  {
    currency: 'EUR',
    balance: { amountMinor: '125000', currency: 'EUR' },
    available: { amountMinor: '125000', currency: 'EUR' },
    reserved: { amountMinor: '0', currency: 'EUR' },
  },
] as const;

/** Sample recipient ids, by first name, for fixtures and tests. */
export const RECIPIENT_IDS = {
  ngozi: '0b6f8e2a-1c3d-4e5f-8a7b-9c0d1e2f3a41',
  chinedu: '1c7a9f3b-2d4e-4f60-9b8c-0d1e2f3a4b52',
  kunle: '2d8b0a4c-3e5f-4071-8c9d-1e2f3a4b5c63',
  tobi: '3e9c1b5d-4f60-4182-9dae-2f3a4b5c6d74',
  amaka: '4fad2c6e-5071-4293-8ebf-3a4b5c6d7e85',
} as const;

export const recipients: readonly {
  id: string;
  name: string;
  country: string;
  bankName: string;
  accountLast4: string;
  relationship: 'FAMILY' | 'FRIEND' | 'BUSINESS' | 'SELF' | 'OTHER';
  status: RecipientStatus;
}[] = [
  {
    id: RECIPIENT_IDS.ngozi,
    name: 'Ngozi Adeyemi',
    country: 'NG',
    bankName: 'Access Bank',
    accountLast4: '3456',
    relationship: 'FAMILY',
    /** Raw 07 §7 state: stays on this "server" side. */
    status: 'ACTIVE',
  },
  {
    id: RECIPIENT_IDS.chinedu,
    name: 'Chinedu Okafor',
    country: 'NG',
    bankName: 'GTBank',
    accountLast4: '7781',
    relationship: 'FRIEND',
    /** Raw 07 §7 state: stays on this "server" side. */
    status: 'ACTIVE',
  },
  {
    id: RECIPIENT_IDS.kunle,
    name: 'Kunle Bello',
    country: 'NG',
    bankName: 'First Bank',
    accountLast4: '2207',
    relationship: 'FAMILY',
    /** Raw 07 §7 state: stays on this "server" side. */
    status: 'ACTIVE',
  },
  {
    id: RECIPIENT_IDS.tobi,
    name: 'Tobi Oladipo',
    country: 'NG',
    bankName: 'UBA',
    accountLast4: '5560',
    relationship: 'FRIEND',
    /** Raw 07 §7 state: stays on this "server" side. */
    status: 'ACTIVE',
  },
  {
    id: RECIPIENT_IDS.amaka,
    name: 'Amaka Eze',
    country: 'NG',
    bankName: 'Zenith Bank',
    accountLast4: '0912',
    relationship: 'FAMILY',
    /** Raw 07 §7 state: stays on this "server" side. */
    status: 'PENDING_VERIFICATION',
  },
];

export interface TransferFixture {
  id: string;
  refSuffix: string;
  status: TransferStatus;
  recipientId: string;
  sendMinor: string;
  receiveMinor: string;
  /** Minutes before "now" the transfer was created, so "Today 14:02" stays true in any run. */
  minutesAgo: number;
}

export const transfers: readonly TransferFixture[] = [
  {
    id: 'a1000000-0000-4000-8000-000000000001',
    refSuffix: '48213A',
    status: 'PAYOUT_SUBMITTED',
    recipientId: RECIPIENT_IDS.ngozi,
    sendMinor: '30000',
    receiveMinor: '58113600',
    minutesAgo: 25,
  },
  {
    id: 'a1000000-0000-4000-8000-000000000002',
    refSuffix: '48190B',
    status: 'PAYOUT_FAILED',
    recipientId: RECIPIENT_IDS.chinedu,
    sendMinor: '15000',
    receiveMinor: '29056800',
    minutesAgo: 312,
  },
  {
    id: 'a1000000-0000-4000-8000-000000000003',
    refSuffix: '47902C',
    status: 'ON_HOLD',
    recipientId: RECIPIENT_IDS.amaka,
    sendMinor: '50000',
    receiveMinor: '96856000',
    minutesAgo: 60 * 24 * 2 + 40,
  },
  {
    id: 'a1000000-0000-4000-8000-000000000004',
    refSuffix: '47551D',
    status: 'COMPLETED',
    recipientId: RECIPIENT_IDS.kunle,
    sendMinor: '8000',
    receiveMinor: '15496960',
    minutesAgo: 60 * 24 * 3 + 90,
  },
  {
    id: 'a1000000-0000-4000-8000-000000000005',
    refSuffix: '47220E',
    status: 'COMPLETED',
    recipientId: RECIPIENT_IDS.tobi,
    sendMinor: '20000',
    receiveMinor: '38742400',
    minutesAgo: 60 * 24 * 6,
  },
  {
    id: 'a1000000-0000-4000-8000-000000000006',
    refSuffix: '46981F',
    status: 'AWAITING_PAYMENT',
    recipientId: RECIPIENT_IDS.ngozi,
    sendMinor: '12000',
    receiveMinor: '23245440',
    minutesAgo: 8,
  },
  {
    id: 'a1000000-0000-4000-8000-000000000007',
    refSuffix: '46510G',
    status: 'REFUNDED',
    recipientId: RECIPIENT_IDS.chinedu,
    sendMinor: '6000',
    receiveMinor: '11622720',
    minutesAgo: 60 * 24 * 11,
  },
  {
    id: 'a1000000-0000-4000-8000-000000000008',
    refSuffix: '46032H',
    status: 'EXPIRED',
    recipientId: RECIPIENT_IDS.tobi,
    sendMinor: '25000',
    receiveMinor: '48428000',
    minutesAgo: 60 * 24 * 15,
  },
];

/** GET /v1/public/corridors: the one launch corridor (UK -> Nigeria, bank payout). */
export const corridors = [
  {
    code: 'GB-NG-BANK',
    country: 'NG',
    sendCurrency: 'GBP',
    receiveCurrency: 'NGN',
    purposes: [
      'FAMILY_SUPPORT',
      'EDUCATION',
      'MEDICAL',
      'PROPERTY',
      'BUSINESS_INVOICE',
      'SAVINGS',
      'GIFT',
      'OTHER',
    ],
    payInMethods: ['OPEN_BANKING', 'CARD', 'WALLET'],
  },
] as const;

/**
 * GET /v1/public/tenant-config. The licensed principal and its FCA reference are not decided
 * (00 CF-01, G-01): they are [PLACEHOLDER] config, never invented in code.
 */
export const tenantConfig = {
  brandName: 'Nexus Exchange',
  principalDisclosure:
    'Nexus Exchange acts as an agent of [PLACEHOLDER licensed principal], authorised and regulated by the Financial Conduct Authority (FRN [PLACEHOLDER]).',
  complaintsContact: '[PLACEHOLDER complaints contact]',
} as const;
