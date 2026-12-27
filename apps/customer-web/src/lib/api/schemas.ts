// story: P19-05 (screens on a mock API) · 11 §1 conventions, §5 payload shapes · CLAUDE.md rules 1, 12
// Wire schemas for the customer API. Every response is parsed here, exactly as the real client will
// parse real responses; P19-02 replaces these with types generated into packages/api-contract and
// a contract test proves the two agree. Money arrives as { amountMinor: string, currency } and
// leaves this file as bigint minor units.
import { isCurrencyCode, toMinor, type CurrencyCode, type Money } from '@nexus/core';
import { z } from 'zod';

export const moneySchema = z
  .object({
    amountMinor: z.string().regex(/^-?\d+$/, 'amountMinor must be an integer string'),
    currency: z.string().refine(isCurrencyCode, 'unsupported currency'),
  })
  .transform((m): Money => ({
    minor: toMinor(m.amountMinor),
    currency: m.currency as CurrencyCode,
  }));

const rateSchema = z.string().regex(/^\d+(\.\d{1,12})?$/, 'rate must be a decimal string');
const isoInstant = z.iso.datetime({ offset: true });

export const profileSchema = z.object({
  id: z.uuid(),
  customerType: z.enum(['PERSONAL', 'BUSINESS']),
  /** null for a business, and for a person whose name is not collected yet. */
  firstName: z.string().min(1).nullable(),
  displayName: z.string().min(1).nullable(),
  /** C2-08, BR-SE-01: the website's idle sign-out time (security.sesscust_web); the API sends it. */
  idleTimeoutMinutes: z.number().int().positive().optional(),
});

const limitWindowSchema = z.object({
  /** cap and remaining are null when set per approval (a business's 365 days). */
  cap: moneySchema.nullable(),
  used: moneySchema,
  remaining: moneySchema.nullable(),
});

/**
 * GET /v1/me/limits: "Tier, used, remaining" (11 §3.2, 06 §6.1, P9-04). limit, used and remaining
 * are the rolling 30 days (W01, W02); used counts every account of the same person (BR-KYC-01).
 */
export const limitsSchema = z.object({
  tier: z.string().nullable(),
  period: z.literal('ROLLING_30_DAYS'),
  limit: moneySchema.nullable(),
  used: moneySchema,
  remaining: moneySchema.nullable(),
  perTransfer: moneySchema,
  rolling30: limitWindowSchema,
  rolling365: limitWindowSchema,
  /** A lower cap for a while after a password reset (BR-AML-16). */
  atoCap: moneySchema.nullable(),
  /** C3-02: what raising the limit needs, and the open request (never a reason, rule 12). */
  upgrade: z.object({
    nextTier: z.enum(['T2', 'T3']).nullable(),
    requirements: z.array(z.enum(['PROOF_OF_ADDRESS', 'PROOF_OF_INCOME'])),
    request: z.object({ status: z.enum(['DOCUMENTS_NEEDED', 'UNDER_REVIEW']) }).nullable(),
  }),
});

/** C3-04: a document or check the customer is asked for (the document only, never why). */
export const kycTaskSchema = z.object({
  id: z.uuid(),
  kind: z.enum(['UPLOAD', 'ID_CHECK']),
  docType: z.enum(['PROOF_OF_ADDRESS', 'PROOF_OF_INCOME']).nullable(),
  status: z.enum(['OPEN', 'DONE', 'CANCELLED']),
  createdAt: z.string(),
});

/** GET /v1/customer/wallets (C9-01): available = balance − reserved (BR-WL-03). */
export const walletSchema = z.object({
  currency: z.string().refine(isCurrencyCode),
  balance: moneySchema,
  /** What can be sent now: the balance less money reserved for transfers (BR-WL-03). */
  available: moneySchema,
  /** Held for transfers being paid from the wallet (BR-WL-12). */
  reserved: moneySchema,
});

export const RELATIONSHIPS = ['FAMILY', 'FRIEND', 'BUSINESS', 'SELF', 'OTHER'] as const;

/** Customer view of a recipient (C6-01). Raw 07 §7 state stays on the server (rule 12). */
export const recipientSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  country: z.string().length(2),
  bankName: z.string().min(1),
  /** Only the last 4 digits ever reach the browser (BR-SE-03 masking). */
  accountLast4: z.string().regex(/^\d{4}$/),
  relationship: z.enum(RELATIONSHIPS),
  customerStatus: z.object({
    label: z.string(),
    tone: z.enum(['success', 'info', 'danger', 'warning', 'neutral']),
    canSend: z.boolean(),
  }),
});

/** Quote (11 §5). Indicative quotes carry expiresAt; locked quotes also carry lockedAt. */
export const quoteSchema = z.object({
  id: z.uuid(),
  type: z.enum(['INDICATIVE', 'LOCKED']),
  corridorCode: z.string(),
  send: moneySchema,
  receive: moneySchema,
  fee: moneySchema,
  total: moneySchema,
  customerRate: rateSchema,
  /** The rate as shown to the customer, already cut to the pair's display decimals by the server
   *  (BR-MN-04 [CONFIG]: 2 for NGN per GBP, 4 for major pairs). */
  rateDisplay: rateSchema,
  /** Localised by the server (11 §5). */
  deliveryEstimate: z.object({ text: z.string().min(1), latestAt: isoInstant }),
  expiresAt: isoInstant,
});

export const customerStatusSchema = z.object({
  label: z.string(),
  tone: z.enum(['success', 'info', 'danger', 'warning', 'neutral']),
  needsCustomer: z.boolean(),
  terminal: z.boolean(),
});

/**
 * Customer view of a transfer. Deliberately NO raw `status`: ON_HOLD / FROZEN would reveal a
 * compliance hold to the customer (rule 12). The server maps state -> customerStatus (OQ-60).
 */
export const customerTransferSchema = z.object({
  id: z.uuid(),
  ref: z.string().regex(/^NX-\d{6}-[A-Z0-9]{6}$/),
  customerStatus: customerStatusSchema,
  recipient: z.object({
    name: z.string().min(1),
    country: z.string().length(2),
    bankName: z.string().min(1).nullable(),
    accountLast4: z
      .string()
      .regex(/^\d{4}$/)
      .nullable(),
  }),
  send: moneySchema,
  receive: moneySchema,
  createdAt: isoInstant,
  actions: z.array(
    z.enum([
      'CANCEL',
      'PAY',
      'ACCEPT_REQUOTE',
      'TOP_UP',
      'CORRECT_RECIPIENT',
      'REFUND',
      'APPROVE',
      'REJECT',
    ]),
  ),
});

/** GET /v1/customer/transfers/{id}: the transfer, what was paid and its history (rule 12). */
export const transferDetailSchema = customerTransferSchema.extend({
  total: moneySchema,
  /** C11-02 tracking rows, from the quote snapshot (BR-TX-01). */
  fee: moneySchema,
  rate: rateSchema,
  /** When it should arrive, while on its way; null otherwise (M15 "Expected by"). */
  expectedBy: isoInstant.nullable(),
  timeline: z.array(z.object({ label: z.string(), at: isoInstant })),
});

/** GET /v1/customer/transfers/{id}/receipt (C11-03, M16, BR-TX-02): delivered transfers only. */
export const receiptSchema = z.object({
  id: z.uuid(),
  ref: customerTransferSchema.shape.ref,
  recipient: customerTransferSchema.shape.recipient,
  send: moneySchema,
  fee: moneySchema,
  total: moneySchema,
  /** What the ledger holds as paid in. */
  paid: moneySchema,
  rate: rateSchema,
  receive: moneySchema,
  payInMethod: z.enum(['OPEN_BANKING', 'CARD', 'WALLET']),
  deliveredAt: isoInstant,
});

export const pageSchema = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), nextCursor: z.string().nullable() });

/** BR-TR-02 purpose codes. Each corridor enables a subset (09 §6 corridor.purpose_list). */
export const PURPOSE_CODES = [
  'FAMILY_SUPPORT',
  'EDUCATION',
  'MEDICAL',
  'PROPERTY',
  'BUSINESS_INVOICE',
  'SAVINGS',
  'GIFT',
  'OTHER',
] as const;
export const purposeSchema = z.enum(PURPOSE_CODES);

export const PAY_IN_METHODS = ['OPEN_BANKING', 'CARD', 'WALLET'] as const;
export const payInMethodSchema = z.enum(PAY_IN_METHODS);

/** GET /v1/public/corridors (11 §3.1): enabled corridors for the tenant. */
export const corridorSchema = z.object({
  code: z.string(),
  country: z.string().length(2),
  sendCurrency: z.string().refine(isCurrencyCode),
  receiveCurrency: z.string().refine(isCurrencyCode),
  purposes: z.array(purposeSchema).min(1),
  payInMethods: z.array(payInMethodSchema).min(1),
});

/** GET /v1/public/tenant-config (11 §3.1): the agent disclosure is G-01 (14 §5). */
export const tenantConfigSchema = z.object({
  brandName: z.string().min(1),
  principalDisclosure: z.string().min(1),
  /** BR-TX-02: the receipt names where to complain (tenant config, OQ-99). */
  complaintsContact: z.string().min(1),
});

/** POST /v1/customer/transfers body (11 §3.2), subset used by W02. */
export const createTransferRequestSchema = z.object({
  indicativeQuoteId: z.uuid(),
  recipientId: z.uuid(),
  purpose: purposeSchema,
  purposeDetail: z.string().max(140).optional(),
  reference: z.string().max(18).optional(),
  payInMethod: payInMethodSchema,
});

/** The created transfer: quote LOCKED, lockExpiresAt set (C7-07, rule 8). */
export const createdTransferSchema = customerTransferSchema.extend({
  quote: quoteSchema,
  lockExpiresAt: isoInstant,
});

export type Profile = z.infer<typeof profileSchema>;
export type Limits = z.infer<typeof limitsSchema>;
export type KycTask = z.infer<typeof kycTaskSchema>;
export type Wallet = z.infer<typeof walletSchema>;
export type Recipient = z.infer<typeof recipientSchema>;
export type Quote = z.infer<typeof quoteSchema>;
export type CustomerTransfer = z.infer<typeof customerTransferSchema>;
export type TransferDetail = z.infer<typeof transferDetailSchema>;
export type Receipt = z.infer<typeof receiptSchema>;
export type TransferAction = CustomerTransfer['actions'][number];
export type Purpose = z.infer<typeof purposeSchema>;
export type PayInMethod = z.infer<typeof payInMethodSchema>;
export type Corridor = z.infer<typeof corridorSchema>;
export type TenantConfig = z.infer<typeof tenantConfigSchema>;
export type CreateTransferRequest = z.infer<typeof createTransferRequestSchema>;
export type CreatedTransfer = z.infer<typeof createdTransferSchema>;
export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}
