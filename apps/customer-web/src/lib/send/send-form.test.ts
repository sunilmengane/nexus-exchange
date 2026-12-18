// story: C7-03, C7-06 · W02 validation · BR-TR-02 · C7-03 AC3
import { describe, expect, it } from 'vitest';
import { buildSendFormSchema, emptySendForm } from './send-form';

const schema = buildSendFormSchema({ remaining: { minor: 470000n, currency: 'GBP' } });
const valid = emptySendForm({
  recipientId: '0b6f8e2a-1c3d-4e5f-8a7b-9c0d1e2f3a41',
  amountText: '300',
  purpose: 'FAMILY_SUPPORT',
  payInMethod: 'OPEN_BANKING',
});

function errors(values: Partial<typeof valid>) {
  const result = schema.safeParse({ ...valid, ...values });
  return result.success
    ? {}
    : Object.fromEntries(result.error.issues.map((i) => [i.path.join('.'), i.message]));
}

describe('send form (W02)', () => {
  it('accepts a complete form', () => {
    expect(errors({})).toEqual({});
  });

  it('requires a recipient, purpose and payment method', () => {
    expect(errors({ recipientId: '', purpose: '', payInMethod: '' })).toEqual({
      recipientId: "Choose who you're sending to.",
      purpose: 'Choose a reason for sending.',
      payInMethod: 'Choose how you want to pay.',
    });
  });

  it('validates the amount exactly and against the remaining allowance (C7-03 AC3)', () => {
    expect(errors({ amountText: '' }).amountText).toBe('Enter an amount like 300 or 300.50');
    expect(errors({ amountText: '0' }).amountText).toBe('Enter an amount like 300 or 300.50');
    expect(errors({ amountText: '3.005' }).amountText).toBe('Enter an amount like 300 or 300.50');
    expect(errors({ amountText: '4700' })).toEqual({});
    expect(errors({ amountText: '4,700.01' }).amountText).toBe(
      'You can send up to £4,700.00 more under your 30-day limit.',
    );
  });

  it('BR-TR-02: "Other" needs a description', () => {
    expect(errors({ purpose: 'OTHER' }).purposeDetail).toBe('Tell us what the money is for.');
    expect(errors({ purpose: 'OTHER', purposeDetail: 'School uniform' })).toEqual({});
  });

  it('C7-06: the recipient reference is at most 18 characters', () => {
    expect(errors({ reference: 'x'.repeat(18) })).toEqual({});
    expect(errors({ reference: 'x'.repeat(19) }).reference).toBe('Use 18 characters or fewer.');
  });
});
