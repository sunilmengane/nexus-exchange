'use server';
// story: C2-01 AC2 · screen: M03 · BR-SE-02 · 11 §3.2 (POST /v1/me/verify-otp, /v1/me/otp/resend) ·
// Checks one sign-up code. Once both the email and the SMS code are right the account is ACTIVE
// (OQ-105) and the visitor goes on to set up two-step sign-in (OQ-106).
import { redirect } from 'next/navigation';
import type {
  ResendState,
  VerifyChannel,
  VerifyState,
} from '../../../../components/signup/verify-form';
import { apiPost } from '../../../../lib/signup/api';
import { readProgress, writeProgress } from '../../../../lib/signup/progress';

const channelOf = (form: FormData): VerifyChannel =>
  form.get('channel') === 'SMS' ? 'SMS' : 'EMAIL';

export async function verifyCode(_state: VerifyState, form: FormData): Promise<VerifyState> {
  const progress = await readProgress();
  if (!progress) redirect('/signup');
  const channel = channelOf(form);
  const res = await apiPost('/v1/me/verify-otp', {
    signupId: progress.signupId,
    channel,
    code: String(form.get('code') ?? '').trim(),
  });
  if (res.status === 200) {
    const verified = {
      EMAIL: res.body.emailVerified === true,
      SMS: res.body.phoneVerified === true,
    };
    await writeProgress({ ...progress, verified });
    redirect(verified.EMAIL && verified.SMS ? '/signup/two-step' : '/signup/verify');
  }
  const code = res.body.code;
  if (code === 'CODE_INVALID' || code === 'CODE_EXPIRED' || code === 'CODE_LOCKED') {
    return { error: code };
  }
  // A malformed code (not six digits) is refused by the API's schema: the same as a wrong one.
  if (res.status === 400) return { error: 'CODE_INVALID' };
  return { error: 'generic' };
}

export async function resendCode(_state: ResendState, form: FormData): Promise<ResendState> {
  const progress = await readProgress();
  if (!progress) redirect('/signup');
  const channel = channelOf(form);
  const res = await apiPost('/v1/me/otp/resend', { signupId: progress.signupId, channel });
  if (res.status === 202) {
    const sentAt = Date.now();
    await writeProgress({ ...progress, sentAt: { ...progress.sentAt, [channel]: sentAt } });
    return { sentAt };
  }
  return { error: res.status === 429 ? 'rateLimited' : 'generic' };
}
