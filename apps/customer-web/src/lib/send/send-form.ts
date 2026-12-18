// story: C7-03, C7-06, C7-07 · screen: W02 · BR-TR-02, C7-03 AC3 (remaining limit inline)
// Validation for the send form. Messages come from i18n; amounts are parsed only by @nexus/core.
import { formatMoney, parseAmountInput, type Money } from '@nexus/core';
import { t } from '@nexus/i18n';
import { z } from 'zod';
import { PAY_IN_METHODS, PURPOSE_CODES } from '../api/schemas';

export const REFERENCE_MAX = 18; // C7-06: partner limit for the recipient reference
export const PURPOSE_DETAIL_MAX = 140;

export function buildSendFormSchema(context: { remaining: Money | null }) {
  return z
    .object({
      recipientId: z.string().min(1, t('send.error.recipient')),
      amountText: z.string(),
      purpose: z.union([z.enum(PURPOSE_CODES), z.literal('')]),
      purposeDetail: z.string().max(PURPOSE_DETAIL_MAX, t('send.error.purposeDetailLength')),
      reference: z
        .string()
        .max(REFERENCE_MAX, t('send.error.referenceLength', { max: String(REFERENCE_MAX) })),
      payInMethod: z.union([z.enum(PAY_IN_METHODS), z.literal('')]),
    })
    .superRefine((values, ctx) => {
      const minor = parseAmountInput(values.amountText, context.remaining?.currency ?? 'GBP');
      if (minor === null || minor <= 0n) {
        ctx.addIssue({ code: 'custom', path: ['amountText'], message: t('quote.amountInvalid') });
      } else if (context.remaining && minor > context.remaining.minor) {
        ctx.addIssue({
          code: 'custom',
          path: ['amountText'],
          message: t('home.calculator.overLimit', { amount: formatMoney(context.remaining) }),
        });
      }
      if (values.purpose === '') {
        ctx.addIssue({ code: 'custom', path: ['purpose'], message: t('send.error.purpose') });
      } else if (values.purpose === 'OTHER' && values.purposeDetail.trim() === '') {
        ctx.addIssue({
          code: 'custom',
          path: ['purposeDetail'],
          message: t('send.error.purposeDetail'),
        });
      }
      if (values.payInMethod === '') {
        ctx.addIssue({
          code: 'custom',
          path: ['payInMethod'],
          message: t('send.error.payInMethod'),
        });
      }
    });
}

export type SendFormValues = z.input<ReturnType<typeof buildSendFormSchema>>;

export const emptySendForm = (prefill: Partial<SendFormValues> = {}): SendFormValues => ({
  recipientId: '',
  amountText: '',
  purpose: '',
  purposeDetail: '',
  reference: '',
  payInMethod: '',
  ...prefill,
});
