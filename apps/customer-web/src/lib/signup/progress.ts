// story: C2-01 · Where the visitor is in sign-up, kept in this site's own HTTP-only cookie between
// /signup, /verify and /signup/two-step. It holds only what the pages show or send back (the sign-up
// id, the email for the final log-in, a masked phone and when each code went); the API decides
// everything, so a changed cookie gains nothing. Gone after 30 minutes or once they log in.
import { cookies } from 'next/headers';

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
}

export async function readProgress(): Promise<SignupProgressCookie | null> {
  const raw = (await cookies()).get(SIGNUP_COOKIE)?.value;
  if (!raw) return null;
  try {
    const value = JSON.parse(
      Buffer.from(raw, 'base64url').toString('utf8'),
    ) as SignupProgressCookie;
    return typeof value.signupId === 'string' && typeof value.email === 'string' ? value : null;
  } catch {
    return null;
  }
}

export async function writeProgress(value: SignupProgressCookie): Promise<void> {
  (await cookies()).set(SIGNUP_COOKIE, Buffer.from(JSON.stringify(value)).toString('base64url'), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: MAX_AGE_SECONDS,
  });
}

export async function clearProgress(): Promise<void> {
  (await cookies()).delete(SIGNUP_COOKIE);
}

/** "a•••@mail.test" */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  return at < 1 ? '•••' : `${email[0]}•••${email.slice(at)}`;
}
