// story: T1-01, T1-02, T2-01, T3-01 · 11 §1 conventions, §3.3 tenant console · CLAUDE.md rules 1, 11, 12
// Wire schemas for the tenant console API (/v1/tenant). Every response is parsed here, exactly as the
// real client will parse real responses (P19-02 replaces these with generated contract types).
// Staff views carry staff labels only; PII arrives already masked (rule 11).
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

const isoInstant = z.iso.datetime({ offset: true });
const tone = z.enum(['success', 'info', 'danger', 'warning', 'neutral']);
const changeSchema = z
  .object({ direction: z.enum(['up', 'down', 'flat']), magnitude: z.string().regex(/^\d+\.\d+$/) })
  .nullable();

export const PERIODS = ['TODAY', 'LAST_7_DAYS', 'MONTH_TO_DATE'] as const;
export const periodSchema = z.enum(PERIODS);

export const staffProfileSchema = z.object({
  name: z.string().min(1),
  role: z.enum(['ADMIN', 'OPERATOR', 'FINANCE', 'COMPLIANCE', 'SUPPORT']),
});

export const tenantSchema = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/),
  brandName: z.string().min(1),
  corridorsSummary: z.string().min(1),
});

/** GET /v1/tenant/dashboard?period= (T1-01). Revenue is the tenant's share only (T1-05). */
export const dashboardSchema = z.object({
  period: periodSchema,
  volume: moneySchema,
  volumeChange: changeSchema,
  transfers: z.number().int().nonnegative(),
  transfersChange: changeSchema,
  revenue: moneySchema,
  revenueChange: changeSchema,
  newCustomers: z.number().int().nonnegative(),
  newCustomersChange: changeSchema,
  successRateBps: z.number().int().min(0).max(10_000),
  successRateChange: changeSchema,
  /** Daily volume for the chart: last 30 days, oldest first. */
  dailyVolume: z.array(z.object({ date: z.iso.date(), volume: moneySchema })).max(31),
});

/** GET /v1/tenant/attention (T1-02): "things only a person can do". */
export const ATTENTION_KINDS = [
  'TRANSFERS_ON_HOLD',
  'KYC_TO_REVIEW',
  'FAILED_PAYOUTS',
  'TICKETS_NEAR_DEADLINE',
  'COMPLAINTS_DUE',
] as const;
export const attentionItemSchema = z.object({
  kind: z.enum(ATTENTION_KINDS),
  count: z.number().int().positive(),
  /** Minutes the oldest item has waited (holds) or minutes to the next deadline (tickets). */
  minutes: z.number().int().nonnegative().optional(),
  /** Days left for the complaint deadline (DISP 1.6, 8 weeks / business days). */
  businessDaysLeft: z.number().int().nonnegative().optional(),
});

export const tenantTransferSchema = z.object({
  id: z.uuid(),
  ref: z.string().regex(/^NX-\d{6}-[A-Z0-9]{6}$/),
  customer: z.object({ id: z.uuid(), name: z.string(), country: z.string().length(2) }),
  recipient: z.object({ name: z.string(), country: z.string().length(2), bankName: z.string() }),
  send: moneySchema,
  receive: moneySchema,
  payInMethod: z.enum(['OPEN_BANKING', 'CARD', 'BANK_TRANSFER', 'WALLET']),
  staffStatus: z.object({
    label: z.string(),
    tone,
    group: z.enum(['IN_PROGRESS', 'ON_HOLD', 'NEEDS_ACTION', 'DELIVERED', 'REFUNDED', 'CLOSED']),
  }),
  createdAt: isoInstant,
});

export const tenantCustomerSchema = z.object({
  id: z.uuid(),
  ref: z.string().regex(/^(CUS|BUS)-\d{5}$/),
  name: z.string().min(1),
  /** Masked by the API (rule 11): first letter and domain only. */
  emailMasked: z.string().regex(/^.•••@.+$/),
  type: z.enum(['INDIVIDUAL', 'BUSINESS']),
  tier: z.string().nullable(),
  staffStatus: z.object({
    label: z.string(),
    tone,
    group: z.enum(['ACTIVE', 'NEEDS_REVIEW', 'ONBOARDING', 'RESTRICTED', 'CLOSED']),
  }),
  riskBand: z.enum(['LOW', 'MEDIUM', 'HIGH']).nullable(),
  sentLifetime: moneySchema,
  joinedAt: isoInstant,
});

export const pageSchema = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), nextCursor: z.string().nullable() });

export type Period = z.infer<typeof periodSchema>;
export type StaffProfile = z.infer<typeof staffProfileSchema>;
export type Tenant = z.infer<typeof tenantSchema>;
export type Dashboard = z.infer<typeof dashboardSchema>;
export type AttentionItem = z.infer<typeof attentionItemSchema>;
export type TenantTransfer = z.infer<typeof tenantTransferSchema>;
export type TenantCustomer = z.infer<typeof tenantCustomerSchema>;
export type TransferGroup = TenantTransfer['staffStatus']['group'];
export type CustomerGroup = TenantCustomer['staffStatus']['group'];
export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}
