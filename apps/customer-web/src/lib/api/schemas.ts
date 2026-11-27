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
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  customerType: z.enum(['PERSONAL', 'BUSINESS']),
});

/** GET /v1/me/limits: "Tier, used, remaining" (11 §3.2). */
export const limitsSchema = z.object({
  tier: z.string(),
  period: z.enum(['MONTH']),
  limit: moneySchema,
  used: moneySchema,
  remaining: moneySchema,
});

export const walletSchema = z.object({
  currency: z.string().refine(isCurrencyCode),
  balance: moneySchema,
});

export const recipientSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  country: z.string().length(2),
  bankName: z.string().min(1),
  /** Only the last 4 digits ever reach the browser (BR-SE-03 masking). */
  accountLast4: z.string().regex(/^\d{4}$/),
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
  recipient: recipientSchema.pick({
    name: true,
    country: true,
    bankName: true,
    accountLast4: true,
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

export const pageSchema = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), nextCursor: z.string().nullable() });

export type Profile = z.infer<typeof profileSchema>;
export type Limits = z.infer<typeof limitsSchema>;
export type Wallet = z.infer<typeof walletSchema>;
export type Recipient = z.infer<typeof recipientSchema>;
export type Quote = z.infer<typeof quoteSchema>;
export type CustomerTransfer = z.infer<typeof customerTransferSchema>;
export type TransferAction = CustomerTransfer['actions'][number];
export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}
