'use server';
// story: C2-05 · 11 §3.2 POST /me/password-reset · Asks the API for a reset link. The answer is the
// same whatever the email (no enumeration), so the page always says "if an account uses it".
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { callPasswordReset } from '../../../lib/api/password-reset-source';

export async function requestReset(formData: FormData) {
  const email = String(formData.get('email') ?? '').trim();
  if (email) await callPasswordReset('request', { email }, (await headers()).get('host'));
  redirect('/forgot-password?sent=1');
}
