// story: C2-01 · OQ-152, OQ-154 · Where the visitor is in sign-up, kept in this site's own HTTP-only
// cookie between /signup, /signup/verify and /signup/two-step (path /signup only). It holds what the
// pages show or send back (the sign-up id, the email for the final log-in, a masked phone, when each
// code went and the resend wait), sealed with AES-256-GCM (./seal) so it can be neither read nor
// changed; the API decides everything anyway. Gone after 30 minutes or once they log in.
import { cookies } from 'next/headers';
import { signupCookieSecret } from '../secrets';
import { openSealed, seal } from './seal';

export const SIGNUP_COOKIE = 'nx_signup';
const MAX_AGE_SECONDS = 30 * 60;

export type SignupChannel = 'EMAIL' | 'SMS';
export interface SignupProgressCookie {
  readonly signupId: string;
  readonly email: string;
  /** The last three digits of the mobile number, for "We texted it to •••123". */
  readonly phoneEnd: string;
  readonly verified: Readonly<Record<SignupChannel, boolean>>;
  /** When each channel's latest code was sent (ms since epoch). */
  readonly sentAt: Readonly<Record<SignupChannel, number>>;
  /** security.otp_resend_seconds as the API gave it at sign-up. */
  readonly resendSeconds: number;
}

// SIGNUP_COOKIE_SECRET, or off Vercel the dev-only fallback (OQ-158).
const secret = () => signupCookieSecret(process.env);

export async function readProgress(): Promise<SignupProgressCookie | null> {
  const raw = (await cookies()).get(SIGNUP_COOKIE)?.value;
  if (!raw) return null;
  const value = openSealed<SignupProgressCookie>(raw, secret());
  return value && typeof value.signupId === 'string' && typeof value.email === 'string'
    ? value
    : null;
}

export async function writeProgress(value: SignupProgressCookie): Promise<void> {
  (await cookies()).set(SIGNUP_COOKIE, seal(value, secret()), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/signup',
    maxAge: MAX_AGE_SECONDS,
  });
}

export async function clearProgress(): Promise<void> {
  (await cookies()).delete({ name: SIGNUP_COOKIE, path: '/signup' });
}

/** "a•••@mail.test" */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  return at < 1 ? '•••' : `${email[0]}•••${email.slice(at)}`;
}
