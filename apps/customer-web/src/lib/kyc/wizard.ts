// story: C3-01 · screens M05–M07 · The KYC wizard's steps, option lists and what comes next. The
// option values are the API's keys (never free text); their labels are i18n keys (rule 14).
import type { MessageKey } from '@nexus/i18n';
import { z } from 'zod';

/** Spec 23: M05 is /onboarding/kyc/document (choose and photograph the ID), M06 /capture (selfie). */
export const KYC_STEPS = [
  'personal',
  'address',
  'purpose',
  'document',
  'capture',
  'review',
] as const;
export type KycStep = (typeof KYC_STEPS)[number];
export const isKycStep = (s: string): s is KycStep => (KYC_STEPS as readonly string[]).includes(s);

export const OCCUPATIONS = [
  'SOFTWARE_ENGINEER',
  'HEALTHCARE',
  'EDUCATION',
  'ENGINEERING',
  'FINANCE',
  'RETAIL',
  'TRANSPORT',
  'PUBLIC_SECTOR',
  'STUDENT',
  'OTHER',
] as const;
export const EMPLOYMENT = [
  'EMPLOYED',
  'SELF_EMPLOYED',
  'STUDENT',
  'RETIRED',
  'UNEMPLOYED',
] as const;
export const PURPOSES = [
  'FAMILY_SUPPORT',
  'SAVINGS',
  'EDUCATION',
  'PROPERTY',
  'BILLS',
  'OTHER',
] as const;
export const MONTHLY_BANDS = ['UP_TO_500', 'UP_TO_2000', 'UP_TO_5000', 'OVER_5000'] as const;
export const SOURCES_OF_FUNDS = [
  'SALARY',
  'BUSINESS_INCOME',
  'SAVINGS',
  'PENSION',
  'OTHER',
] as const;
/** OQ-171: a short list until the country directory lands; the API checks the sending countries. */
export const COUNTRIES = ['GB', 'IE', 'NG'] as const;
export const ADDRESS_COUNTRIES = ['GB', 'IE'] as const;

export const optionLabel = (
  group: 'occupation' | 'employment' | 'purpose' | 'monthly' | 'funds' | 'country',
  value: string,
) => `kyc.option.${group}.${value}` as MessageKey;

const addressSchema = z.object({
  line1: z.string(),
  line2: z.string().optional(),
  city: z.string(),
  postcode: z.string(),
  country: z.string(),
});
export type KycAddress = z.infer<typeof addressSchema>;

export const kycSchema = z.object({
  status: z.enum([
    'NOT_STARTED',
    'IN_PROGRESS',
    'VERIFYING',
    'APPROVED',
    'RETRY',
    'UNDER_REVIEW',
    'REJECTED',
  ]),
  required: z.boolean(),
  canSend: z.boolean(),
  addressHistoryYears: z.number().int(),
  awaitingProvider: z.boolean(),
  steps: z.array(
    z.object({ key: z.enum(['personal', 'address', 'purpose', 'identity']), done: z.boolean() }),
  ),
  // C3-04: what the customer is asked for (the document only, never why).
  tasks: z.array(
    z.object({ id: z.string(), kind: z.string(), docType: z.string().nullable().optional() }),
  ),
  saved: z.object({
    personal: z
      .object({
        firstName: z.string(),
        middleName: z.string().nullable(),
        lastName: z.string(),
        dob: z.string(),
        nationality: z.array(z.string()),
        occupation: z.string(),
        employmentStatus: z.string(),
      })
      .nullable(),
    address: z
      .object({
        address: addressSchema,
        addressSince: z.string(),
        previousAddress: addressSchema.nullable(),
      })
      .nullable(),
    purpose: z
      .object({
        purpose: z.string(),
        expectedMonthlyBand: z.string(),
        sourceOfFunds: z.string(),
      })
      .nullable(),
  }),
});
export type Kyc = z.infer<typeof kycSchema>;

/** Sample mode only (no API configured): the sample customer is verified. Never an error fallback. */
export const APPROVED_KYC: Kyc = {
  status: 'APPROVED',
  required: false,
  canSend: true,
  addressHistoryYears: 3,
  awaitingProvider: false,
  steps: [],
  tasks: [],
  saved: { personal: null, address: null, purpose: null },
};

/** The API's step keys as the website's pages: the ID check is the document page (M05). */
const PAGE_OF = {
  personal: 'personal',
  address: 'address',
  purpose: 'purpose',
  identity: 'document',
} as const;

/**
 * The step the wizard continues at: the first one not done; the ID check again after a failed one
 * (C3-01 AC4); the review once everything is in. Null when the wizard is not this customer's to do.
 */
export function nextKycStep(kyc: Kyc): KycStep | null {
  if (!kyc.required) return null;
  if (kyc.status === 'RETRY') return 'document';
  const open = kyc.steps.find((s) => !s.done);
  // The photos are with the provider: wait on the capture page, never a new attempt (OQ-177).
  if (open?.key === 'identity' && kyc.awaitingProvider) return 'capture';
  return open ? PAGE_OF[open.key] : 'review';
}

export function nextKycPath(kyc: Kyc): string | null {
  const step = nextKycStep(kyc);
  return step ? `/onboarding/kyc/${step}` : null;
}

/**
 * Whether a step's page may open: any step up to the next one (earlier ones to edit); the selfie
 * (capture) together with the document, as both are the one ID check. Later ones send the customer
 * to the next step (e.g. the review with steps missing).
 */
export function canOpenStep(kyc: Kyc, step: KycStep): boolean {
  const next = nextKycStep(kyc);
  if (!next) return false;
  if (step === 'capture' && next === 'document') return true;
  if (step === 'document' && next === 'capture') return true;
  return KYC_STEPS.indexOf(step) <= KYC_STEPS.indexOf(next);
}

/** C3-01: a previous address is needed below `years` at the current one (the API decides too). */
export function needsPreviousAddress(since: string, today: string, years = 3): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) return false;
  const [y, m, d] = since.split('-').map(Number) as [number, number, number];
  const enough = `${String(y + years).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return enough > today;
}
