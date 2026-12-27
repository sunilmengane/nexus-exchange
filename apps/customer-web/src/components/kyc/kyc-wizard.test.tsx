// story: C3-01 · screens M05–M07 · The wizard's forms: options are chosen from lists (the API's
// keys), the API's answers are shown, the review lists every answer with edit links, and the mock
// SDK finishes the check with its token.
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Kyc } from '../../lib/kyc/wizard';
import { a11yProblems } from '../../lib/test/a11y';
import { AddressForm } from './address-form';
import { SelfieStep } from './identity-check';
import { MockSdk } from './mock-sdk';
import { PersonalForm } from './personal-form';
import { KycReview } from './review';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace: push }) }));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let calls: { url: string; body: unknown }[];
let answer: () => Response;

beforeEach(() => {
  calls = [];
  answer = () => new Response(null, { status: 204 });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return answer();
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockReset();
});

const KYC: Kyc = {
  status: 'IN_PROGRESS',
  required: true,
  canSend: false,
  addressHistoryYears: 3,
  awaitingProvider: false,
  tasks: [],
  steps: [
    { key: 'personal', done: true },
    { key: 'address', done: true },
    { key: 'purpose', done: true },
    { key: 'identity', done: true },
  ],
  saved: {
    personal: {
      firstName: 'Green',
      middleName: null,
      lastName: 'Okafor',
      dob: '1990-01-31',
      nationality: ['GB'],
      occupation: 'HEALTHCARE',
      employmentStatus: 'EMPLOYED',
    },
    address: {
      address: { line1: '1 Test Street', city: 'London', postcode: 'E1 1AA', country: 'GB' },
      addressSince: '2024-05-01',
      previousAddress: { line1: '2 Old Road', city: 'Leeds', postcode: 'LS1 1AA', country: 'GB' },
    },
    purpose: {
      purpose: 'FAMILY_SUPPORT',
      expectedMonthlyBand: 'UP_TO_500',
      sourceOfFunds: 'SALARY',
    },
  },
};

describe('C3-01 KYC wizard screens', () => {
  it('the occupation is chosen from a list', async () => {
    const user = userEvent.setup();
    render(<PersonalForm saved={null} />);
    const occupation = screen.getByLabelText('Occupation');
    expect(occupation.tagName).toBe('SELECT');
    const options = within(occupation)
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options).toContain('Healthcare');
    await user.type(screen.getByLabelText('First name'), 'Green');
    await user.type(screen.getByLabelText('Last name'), 'Okafor');
    await user.type(screen.getByLabelText('Date of birth'), '1990-01-31');
    await user.selectOptions(screen.getByLabelText('Nationality'), 'GB');
    await user.selectOptions(occupation, 'HEALTHCARE');
    await user.selectOptions(screen.getByLabelText('Employment status'), 'EMPLOYED');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(calls[0]).toEqual({
      url: '/api/kyc/steps/personal',
      body: {
        firstName: 'Green',
        middleName: null,
        lastName: 'Okafor',
        dob: '1990-01-31',
        nationality: ['GB'],
        occupation: 'HEALTHCARE',
        employmentStatus: 'EMPLOYED',
      },
    });
    expect(push).toHaveBeenCalledWith('/onboarding/kyc/address');
  });

  it('BR-KYC-08 the API refusing an under-18 date of birth is shown on the field', async () => {
    const user = userEvent.setup();
    answer = () =>
      json({ code: 'VALIDATION_FAILED', fields: [{ path: 'dob', code: 'UNDER_18' }] }, 400);
    render(<PersonalForm saved={KYC.saved.personal} />);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect((await screen.findByRole('alert')).textContent).toContain('18 or over');
    expect(push).not.toHaveBeenCalled();
  });

  it('C3-01 a recent address asks for the previous one', async () => {
    const user = userEvent.setup();
    render(<AddressForm saved={null} today="2026-12-25" years={3} />);
    expect(screen.queryByText('Your previous address')).toBeNull();
    await user.type(screen.getByLabelText('Living here since'), '2025-01-01');
    expect(screen.getByText('Your previous address')).toBeTruthy();
  });

  it('the review page shows every answer with edit links', () => {
    render(<KycReview kyc={KYC} />);
    for (const text of [
      'Green',
      'Okafor',
      '31 Jan 1990',
      '1 May 2024',
      'United Kingdom',
      'Healthcare',
      'Employed',
      '1 Test Street, London, E1 1AA, United Kingdom',
      '2 Old Road, Leeds, LS1 1AA, United Kingdom',
      'Supporting family',
      'Up to £500',
      'Salary',
    ]) {
      expect(screen.getAllByText(text).length).toBeGreaterThan(0);
    }
    const edits = screen.getAllByRole('link', { name: /^Edit / });
    expect(edits.map((a) => a.getAttribute('href'))).toEqual([
      '/onboarding/kyc/personal',
      '/onboarding/kyc/address',
      '/onboarding/kyc/purpose',
      '/onboarding/kyc/document',
    ]);
    expect(screen.getByRole('button', { name: 'Send for checking' }).hasAttribute('disabled')).toBe(
      false,
    );
  });

  it('C3-04 with a document asked for, the review links to it and does not submit', () => {
    render(
      <KycReview
        kyc={{
          ...KYC,
          status: 'UNDER_REVIEW',
          tasks: [
            {
              id: 'f0000000-0000-4000-8000-000000000001',
              kind: 'UPLOAD',
              docType: 'PROOF_OF_ADDRESS',
            },
          ],
        }}
      />,
    );
    expect(screen.getByRole('link', { name: 'Send documents' }).getAttribute('href')).toBe(
      '/profile/documents',
    );
    expect(screen.queryByRole('button', { name: /submit/i })).toBeNull();
  });

  it('the review submits, then waits on the Verifying page', async () => {
    const user = userEvent.setup();
    render(<KycReview kyc={KYC} />);
    await user.click(screen.getByRole('button', { name: 'Send for checking' }));
    expect(calls.map((c) => c.url)).toEqual(['/api/kyc/submit']);
    expect(push).toHaveBeenCalledWith('/onboarding/kyc/verifying');
  });

  it('the mock SDK finishes the check with its token, after the selfie', async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    render(<MockSdk token="mocksdk_abc.def" stage="selfie" onDone={onDone} />);
    await user.click(screen.getByRole('button', { name: 'Capture my selfie' }));
    expect(calls).toEqual([{ url: '/api/kyc/mock-complete', body: { token: 'mocksdk_abc.def' } }]);
    expect(onDone).toHaveBeenCalledOnce();
  });

  it('WCAG the API refusing a field marks it invalid, describes it and moves focus to it', async () => {
    const user = userEvent.setup();
    answer = () =>
      json(
        {
          code: 'VALIDATION_FAILED',
          fields: [
            { path: 'addressSince', code: 'IN_FUTURE' },
            { path: 'address.country', code: 'COUNTRY_NOT_SUPPORTED' },
          ],
        },
        400,
      );
    render(<AddressForm saved={KYC.saved.address} today="2026-12-25" years={3} />);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    const country = await screen
      .findByLabelText('Country', { selector: 'select' })
      .catch(() => screen.getAllByLabelText('Country')[0] as HTMLElement);
    expect(country.getAttribute('aria-invalid')).toBe('true');
    const countryError = document.getElementById(country.getAttribute('aria-describedby') ?? '');
    expect(countryError?.textContent).toContain("can't open accounts");
    const since = screen.getByLabelText('Living here since');
    expect(since.getAttribute('aria-invalid')).toBe('true');
    expect(
      document.getElementById(since.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toContain('future');
    // The first invalid field in the form's order has the focus.
    expect(document.activeElement).toBe(country);
  });

  it('WCAG any refused field the API names is marked on that field', async () => {
    const user = userEvent.setup();
    answer = () =>
      json({ code: 'VALIDATION_FAILED', fields: [{ path: 'lastName', code: 'TOO_LONG' }] }, 400);
    render(<PersonalForm saved={KYC.saved.personal} />);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    const last = screen.getByLabelText('Last name');
    await vi.waitFor(() => expect(last.getAttribute('aria-invalid')).toBe('true'));
    expect(document.getElementById(last.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      'Check this answer.',
    );
    expect(document.activeElement).toBe(last);
  });

  it('WCAG the forms and the review pass the structural checks', () => {
    for (const ui of [
      <PersonalForm key="p" saved={null} />,
      <AddressForm key="a" saved={KYC.saved.address} today="2026-12-25" years={3} />,
      <KycReview key="r" kyc={KYC} />,
    ]) {
      const { container, unmount } = render(ui);
      expect(a11yProblems(container)).toEqual([]);
      unmount();
    }
  });

  it('C3-01 the capture page keeps asking while the provider answers, and stops when left', async () => {
    answer = () =>
      json({
        ...KYC,
        awaitingProvider: true,
        steps: KYC.steps.map((s) => ({ ...s, done: s.key !== 'identity' })),
      });
    const { unmount } = render(<SelfieStep awaiting pollMs={10} />);
    await vi.waitFor(() =>
      expect(calls.filter((c) => c.url === '/api/kyc').length).toBeGreaterThan(1),
    );
    // The selfie can still be taken meanwhile.
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
    unmount();
    const asked = calls.length;
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(calls.length).toBe(asked);
  });
});
