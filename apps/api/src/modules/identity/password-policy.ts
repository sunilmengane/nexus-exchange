// story: C2-01 · 04a C2-01 AC1 (password min 12, zxcvbn ≥ 3, not in breached list) · 13 §1 ·
// 25 security.pwd · rule 11 · Whether a new password may be used. In order: long enough, strong enough
// (zxcvbn, with the person's email as a hint, so a password made of it scores low), and not in the
// breached list. The breach check goes through BreachedPasswordPort with only the first five
// characters of the SHA-1 (k-anonymity). When it cannot answer the password is let through (fail
// open) and the metric password.breach_check_unavailable is counted. The password is never logged.
import { createHash } from 'node:crypto';
import { settingDefault } from '@nexus/core';
import { ZxcvbnFactory } from '@zxcvbn-ts/core';
import { adjacencyGraphs, dictionary } from '@zxcvbn-ts/language-common';
import type { BreachedPasswordPort } from '../integrations';

export type PasswordRefusal = 'TOO_SHORT' | 'TOO_WEAK' | 'BREACHED';
export type PasswordCheck = { ok: true } | { ok: false; reason: PasswordRefusal };

/** zxcvbn's score (0–4) a password needs (C2-01 AC1). */
export const MIN_PASSWORD_SCORE = 3;

export interface PasswordCheckOptions {
  /** The person's email: a password made of it is weak. */
  readonly email: string;
  readonly breached: BreachedPasswordPort;
  /** security.pwd; the registry default (12) when left out. */
  readonly minLength?: number;
  /** Counts a metric by name (default: a structured log line). */
  readonly metric?: (name: string) => void;
}

const logMetric = (name: string) =>
  console.warn(JSON.stringify({ level: 'warn', metric: name, value: 1 }));

let zxcvbn: ZxcvbnFactory | null = null;
const strength = () =>
  (zxcvbn ??= new ZxcvbnFactory({ dictionary: { ...dictionary }, graphs: adjacencyGraphs }));

export async function checkPassword(
  password: string,
  opts: PasswordCheckOptions,
): Promise<PasswordCheck> {
  const minLength = opts.minLength ?? settingDefault('security.pwd');
  // Characters as people count them (an emoji is one), like Postgres length().
  if ([...password].length < minLength) return { ok: false, reason: 'TOO_SHORT' };

  const email = opts.email.trim().toLowerCase();
  const hints = [email, email.split('@')[0] ?? ''].filter((h) => h.length > 0);
  if (strength().check(password, hints).score < MIN_PASSWORD_SCORE) {
    return { ok: false, reason: 'TOO_WEAK' };
  }

  const sha1 = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
  let breached: boolean | null;
  try {
    breached = await opts.breached.isBreached(sha1.slice(0, 5), sha1.slice(5));
  } catch {
    breached = null;
  }
  if (breached === null) {
    (opts.metric ?? logMetric)('password.breach_check_unavailable');
    return { ok: true };
  }
  return breached ? { ok: false, reason: 'BREACHED' } : { ok: true };
}
