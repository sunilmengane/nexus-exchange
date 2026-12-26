// story: T1-01, T1-02, T2-01, T2-02, T3-01, T3-02 · 11 §1 conventions, §3.3 tenant console · CLAUDE.md rules 1, 11, 12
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

/** Rule 11 guard: masked payment instruments never carry a full card or account number. */
const maskedText = z.string().refine((v) => !/\d{5,}/.test(v), 'must be masked');

/**
 * GET /v1/tenant/transfers/{id} (T3-02, 11 §5 TenantTransferView). The quote is the immutable
 * snapshot; the tenant sees its own margin, the Client's only when `tenant.showClientMargin` is on
 * (14 §, default off). Timeline and compliance use staff views (rule 12); `caseRef` is present only
 * for `tenant.compliance.read` (02 §4.2) and never a reason.
 */
export const tenantTransferDetailSchema = tenantTransferSchema.extend({
  recipient: tenantTransferSchema.shape.recipient.extend({
    // '••••' alone: the API could not read the account (it degrades the row rather than failing).
    accountMasked: z.string().regex(/^•+\d{0,4}$/),
    nameCheck: z.enum(['MATCHED', 'NOT_CHECKED']),
  }),
  quote: z.object({
    fee: moneySchema,
    total: moneySchema,
    customerRate: z.string().regex(/^\d+(?:\.\d{1,12})?$/),
    tenantMarginBps: z.number().int().min(0).max(10_000),
    tenantRevenue: moneySchema,
    clientRevenue: moneySchema.optional(),
  }),
  payment: z.object({ instrument: maskedText.nullable() }),
  timeline: z
    .array(
      z.object({
        /** i18n key suffix under `staff.transfer.event.` */
        event: z.string().regex(/^[a-z][A-Za-z]+$/),
        state: z.enum(['DONE', 'CURRENT', 'FAILED']),
        at: isoInstant,
        actor: z.object({
          type: z.enum(['CUSTOMER', 'STAFF', 'SYSTEM', 'PARTNER']),
          name: z.string().min(1).nullable(),
        }),
      }),
    )
    .min(1),
  payoutAttempts: z.array(
    z.object({
      attempt: z.number().int().positive(),
      partner: z.string().min(1),
      partnerRef: z.string().min(1),
      result: z.enum(['SUBMITTED', 'ACCEPTED', 'REJECTED']),
      /** The partner's own words (e.g. "Account closed"), shown to staff as data. */
      partnerMessage: z.string().nullable(),
      at: isoInstant,
    }),
  ),
  compliance: z.object({
    status: z.enum(['NOT_CHECKED', 'CHECKING', 'IN_REVIEW', 'CLEARED', 'CLOSED']),
    caseRef: z
      .string()
      .regex(/^CASE-\d+$/)
      .nullable(),
  }),
  /** Staff actions accepted now (rule 14): buttons render from this and nothing else. */
  actions: z
    .array(
      z.enum(['RELEASE', 'ESCALATE', 'REFUND', 'RETRY_PAYOUT', 'REBOOK_FX', 'PAYOUT_NOT_FOUND']),
    )
    .default([]),
  /** The refund in progress, if any: a status word, never a reason (rule 12). */
  refund: z
    .object({ status: z.string(), attempt: z.number().int().positive() })
    .nullable()
    .default(null),
});

export const tenantCustomerSchema = z.object({
  id: z.uuid(),
  ref: z.string().regex(/^(CUS|BUS)-\d{5,}$/),
  name: z.string().min(1),
  /** Masked by the API (rule 11): first letter and domain only. */
  /** Null when no login account acts for the customer (e.g. a business set up by staff). */
  emailMasked: z
    .string()
    .regex(/^.•••@.+$/)
    .nullable(),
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

/**
 * GET /v1/tenant/customers/{id} (T2-02 customer 360, overview). Personal details arrive masked
 * (rule 11; revealing is a separate, audited call). Limits are the customer's rolling windows
 * against the tier's limits (06 §6.1, settings in 25); a null limit means "set per approval".
 * `personal` is null for business customers, whose view is T2-06.
 */
export const tenantCustomerDetailSchema = tenantCustomerSchema.extend({
  stats: z.object({
    transferCount: z.number().int().nonnegative(),
    averageTransfer: moneySchema.nullable(),
    lastActiveAt: isoInstant.nullable(),
    openTickets: z.number().int().nonnegative(),
  }),
  personal: z
    .object({
      /** Null when the customer's account has no phone yet. */
      phoneMasked: z
        .string()
        .regex(/^\+\d{1,3} [• ]+\d{4}$/)
        .nullable(),
      dateOfBirthMasked: z
        .string()
        .regex(/^••\/••\/\d{4}$/)
        .nullable(),
      addressMasked: z
        .string()
        .regex(/^•• \D+$/)
        .nullable(),
      /** ISO 3166-1 alpha-2 codes. */
      nationalities: z.array(z.string().regex(/^[A-Z]{2}$/)),
      occupation: z.string().min(1).nullable(),
    })
    .nullable(),
  limits: z.object({
    reviewedAt: isoInstant.nullable(),
    windows: z.array(
      z.object({
        window: z.enum(['ROLLING_30_DAYS', 'ROLLING_365_DAYS']),
        used: moneySchema,
        limit: moneySchema.nullable(),
      }),
    ),
  }),
  devices: z.array(
    z.object({
      id: z.uuid(),
      kind: z.enum(['APP', 'WEB']),
      name: z.string().min(1),
      appVersion: z.string().nullable(),
      trusted: z.boolean(),
      lastSeenAt: isoInstant,
      city: z.string().nullable(),
    }),
  ),
  recipients: z.array(
    z.object({
      name: z.string().min(1),
      country: z.string().length(2),
      bankName: z.string().min(1),
      // '••••' alone: the API could not read the account (it degrades the row rather than failing).
      accountMasked: z.string().regex(/^•+\d{0,4}$/),
      nameCheck: z.enum(['MATCHED', 'NOT_CHECKED']),
      transferCount: z.number().int().positive(),
      lastPayoutFailedAt: isoInstant.nullable(),
    }),
  ),
});

export const pageSchema = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), nextCursor: z.string().nullable() });

export type Period = z.infer<typeof periodSchema>;
export type StaffProfile = z.infer<typeof staffProfileSchema>;
export type Tenant = z.infer<typeof tenantSchema>;
export type Dashboard = z.infer<typeof dashboardSchema>;
export type AttentionItem = z.infer<typeof attentionItemSchema>;
export type TenantTransfer = z.infer<typeof tenantTransferSchema>;
export type TenantTransferDetail = z.infer<typeof tenantTransferDetailSchema>;
export type TenantCustomer = z.infer<typeof tenantCustomerSchema>;
export type TenantCustomerDetail = z.infer<typeof tenantCustomerDetailSchema>;
export type TransferGroup = TenantTransfer['staffStatus']['group'];
export type CustomerGroup = TenantCustomer['staffStatus']['group'];
export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}
