// P1-03 · Reads the step-up code from the mock email outbox (CONNECTOR_MODE=mock): the API writes
// each email as one JSON line to <MOCK_OUTBOX_DIR>/email.jsonl (default: the temp folder's
// nexus-mock-outbox), the same place the API's mock messaging uses. Local and CI only; fake people.
// Used by the journey e2e (e2e/transfer-journey.spec.ts) and by `pnpm demo:code stepup ...`.
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** MOCK_OUTBOX_DIR from the environment, else from apps/api/.env.local, else the default. */
export function outboxDir(): string {
  if (process.env.MOCK_OUTBOX_DIR) return process.env.MOCK_OUTBOX_DIR;
  const envFile = 'apps/api/.env.local';
  if (existsSync(envFile)) {
    const line = readFileSync(envFile, 'utf8')
      .split(/\r?\n/)
      .find((l) => l.startsWith('MOCK_OUTBOX_DIR='));
    const value = line
      ?.slice('MOCK_OUTBOX_DIR='.length)
      .trim()
      .replace(/^["']|["']$/g, '');
    if (value) return value;
  }
  return join(tmpdir(), 'nexus-mock-outbox');
}

interface OutboxEmail {
  to?: string;
  tag?: string;
  text?: string;
  at?: string;
}

/**
 * The newest step-up code emailed to `email` at or after `since` (ms since epoch), or null. A new
 * code is only sent when asked for, so the newest one is the one that works.
 */
export function latestStepUpCode(email: string, since: number, dir = outboxDir()): string | null {
  const file = join(dir, 'email.jsonl');
  if (!existsSync(file)) return null;
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  for (const line of lines.reverse()) {
    let mail: OutboxEmail;
    try {
      mail = JSON.parse(line) as OutboxEmail;
    } catch {
      continue;
    }
    if (mail.tag !== 'auth.stepup' || mail.to !== email) continue;
    if (Date.parse(mail.at ?? '') < since) return null;
    return /action is (\d{6})\./.exec(mail.text ?? '')?.[1] ?? null;
  }
  return null;
}

/**
 * The newest step-up email to `email` with how long its code lives: the API writes the real life
 * (setting security.stepup_ttl_seconds) into the message, so nothing here is hard-coded.
 */
export function newestStepUpCode(
  email: string,
  dir = outboxDir(),
): { code: string; sentAt: number; minutes: number } | null {
  const file = join(dir, 'email.jsonl');
  if (!existsSync(file)) return null;
  for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean).reverse()) {
    let mail: OutboxEmail;
    try {
      mail = JSON.parse(line) as OutboxEmail;
    } catch {
      continue;
    }
    if (mail.tag !== 'auth.stepup' || mail.to !== email) continue;
    const code = /action is (\d{6})\./.exec(mail.text ?? '')?.[1];
    const minutes = Number(/works for (\d+) minutes/.exec(mail.text ?? '')?.[1]);
    if (!code || !Number.isFinite(minutes)) return null;
    return { code, sentAt: Date.parse(mail.at ?? ''), minutes };
  }
  return null;
}

/** Waits for the step-up email to arrive (the API sends it while answering the request). */
export async function waitForStepUpCode(
  email: string,
  since: number,
  timeoutMs = 20_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const code = latestStepUpCode(email, since);
    if (code) return code;
    if (Date.now() > deadline) throw new Error(`no step-up email for ${email} in the mock outbox`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/**
 * C2-01 · Waits for the newest sign-up code sent to `to` (an email address, or an E.164 number for
 * SMS) at or after `since`. Email codes come tagged `auth.otp.signup`; SMS codes are the first six
 * digits of the text.
 */
export async function waitForSignupCode(
  channel: 'email' | 'sms',
  to: string,
  since: number,
  timeoutMs = 20_000,
  dir = outboxDir(),
): Promise<string> {
  const file = join(dir, `${channel}.jsonl`);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (existsSync(file)) {
      for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean).reverse()) {
        let msg: OutboxEmail;
        try {
          msg = JSON.parse(line) as OutboxEmail;
        } catch {
          continue;
        }
        if (msg.to !== to || Date.parse(msg.at ?? '') < since) continue;
        if (channel === 'email' && msg.tag !== 'auth.otp.signup') continue;
        const code = /\b(\d{6})\b/.exec(msg.text ?? '')?.[1];
        if (code) return code;
      }
    }
    if (Date.now() > deadline) throw new Error(`no sign-up ${channel} code for ${to}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/**
 * The newest message on `channel` (email.jsonl or sms.jsonl) to `to` written at or after `since`
 * whose text matches `pattern`: the first capture group, or null. C2-05 reads the reset link and the
 * reset code this way.
 */
export function newestMatch(
  channel: 'email' | 'sms',
  to: string,
  since: number,
  pattern: RegExp,
  dir = outboxDir(),
): string | null {
  const file = join(dir, `${channel}.jsonl`);
  if (!existsSync(file)) return null;
  for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean).reverse()) {
    let mail: OutboxEmail;
    try {
      mail = JSON.parse(line) as OutboxEmail;
    } catch {
      continue;
    }
    if (mail.to !== to) continue;
    if (Date.parse(mail.at ?? '') < since) return null;
    const found = pattern.exec(mail.text ?? '')?.[1];
    if (found) return found;
  }
  return null;
}
