'use server';
// story: C2-01, C2-02 · screen: M02 · 11 §3.2 (POST /v1/me/signup) · The create-account step. The API
// answers 202 for a new and an existing email alike (C2-01 AC3), so the next page is always the code
// step; refused fields come back as the API's reason codes for the form to show.
import { redirect } from 'next/navigation';
import type { SignupField, SignupFormState } from '../../../components/signup/signup-form';
import { apiPost, signupOptions } from '../../../lib/signup/api';
import { writeProgress } from '../../../lib/signup/progress';

const FIELDS: readonly SignupField[] = [
  'email',
  'phone',
  'password',
  'residenceCountry',
  'acceptedLegalIds',
];

export async function startSignup(
  _state: SignupFormState,
  form: FormData,
): Promise<SignupFormState> {
  const text = (name: string) => String(form.get(name) ?? '').trim();
  if (form.get('acceptTerms') !== 'true') {
    return { fields: { acceptedLegalIds: 'MUST_ACCEPT_CURRENT' } };
  }
  const email = text('email');
  const phone = text('phone');
  const res = await apiPost('/v1/me/signup', {
    type: text('type') === 'BUSINESS' ? 'BUSINESS' : 'INDIVIDUAL',
    email,
    phone,
    // Not trimmed: spaces may be part of a password.
    password: String(form.get('password') ?? ''),
    residenceCountry: text('residenceCountry'),
    acceptedLegalIds: text('acceptedLegalIds').split(',').filter(Boolean),
    marketingConsent: form.get('marketingConsent') === 'true',
  });
  if (res.status === 202 && typeof res.body.signupId === 'string') {
    // The resend wait the code page counts down (security.otp_resend_seconds, OQ-155).
    const resendSeconds = (await signupOptions())?.resendSeconds ?? 60;
    const now = Date.now();
    await writeProgress({
      signupId: res.body.signupId,
      email,
      phoneEnd: phone.replace(/\D/g, '').slice(-3),
      verified: { EMAIL: false, SMS: false },
      sentAt: { EMAIL: now, SMS: now },
      resendSeconds,
    });
    redirect('/signup/verify');
  }
  if (res.status === 400 && Array.isArray(res.body.fields)) {
    const fields: Partial<Record<SignupField, string>> = {};
    for (const f of res.body.fields as { path?: unknown; code?: unknown }[]) {
      const path = String(f.path ?? '').split('.')[0] as SignupField;
      if (FIELDS.includes(path) && !fields[path]) fields[path] = String(f.code ?? '');
    }
    if (fields.acceptedLegalIds === 'MUST_ACCEPT_CURRENT') {
      // The Terms or Privacy notice changed while they filled in the form: show the new ones.
      const options = await signupOptions();
      if (options) {
        return {
          fields,
          legal: {
            termsId: options.terms.id,
            privacyId: options.privacy.id,
            termsBody: options.terms.bodyMd,
            privacyBody: options.privacy.bodyMd,
          },
        };
      }
    }
    if (Object.keys(fields).length > 0) return { fields };
  }
  return { error: res.status === 429 ? 'rateLimited' : 'generic' };
}
