// story: C2-01 (foundations) · BR-SE-02 (OTP: 6 digits, valid 10 minutes, 5 tries, resend after 60 s)
// · 25 security.otp_* · Review Focus 2 · rules 4, 5, 10, 11
// One-time codes that prove a person's email or phone, for sign-up and password reset. Both run in the
// caller's withTenant() transaction (the API acts as SYSTEM for an unauthenticated request, or as the
// person). Only an HMAC of "<challenge id>:<code>" is stored (keyed, OQ-83); the code is never logged.
//   issueOtp()  refuses a resend inside security.otp_resend_seconds and more than
//               security.otp_max_per_hour codes per person and channel in an hour (locked, used and
//               replaced codes count, so guessing across resends gains nothing), replaces the
//               person's open code for the same channel and purpose, and sends the new one through
//               the email or SMS port with the deterministic reference otp:<challengeId>:1.
//               A sign-up code belongs to the sign-up (identity.signup, OQ-145), not an account: it
//               goes to the address the sign-up gives, or nowhere for a decoy (an email that already
//               has an account), with the same limits either way (C2-01 AC3). With deferSend the
//               message goes out only when the caller calls send() after its commit (no network call
//               inside the transaction).
//   verifyOtp() answers OK once for the right code, WRONG for a wrong one (and for an unknown
//               challenge), EXPIRED for a code past its life, replaced or already used, and LOCKED
//               once security.otp_max_attempts wrong codes were given (even for the right code).
import { AppError, settingDefault, smsSenderId } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';
import { t, type MessageKey } from '@nexus/i18n';
import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import type { EmailPort, SmsPort } from '../integrations';
import type { SettingsService } from '../platform-settings';
import { tenantBrandName } from '../tenancy';

export type OtpChannel = 'EMAIL' | 'SMS';
export type OtpPurpose = 'SIGNUP' | 'PASSWORD_RESET';
export type OtpOutcome = 'OK' | 'WRONG' | 'EXPIRED' | 'LOCKED';

export interface OtpDeps {
  readonly email: EmailPort;
  readonly sms: SmsPort;
  /** Key of the code HMAC (32+ characters, OTP_CODE_KEY; from Vault before live, OQ-110). */
  readonly codeKey: string;
  /** Platform settings; without them the registry defaults apply. */
  readonly settings?: Pick<SettingsService, 'get'>;
  readonly now?: () => Date;
}

export interface IssueOtpInput {
  readonly tenantId: string;
  /** The person's account (password reset); exactly one of accountId and signup. */
  readonly accountId?: string;
  /**
   * A sign-up in progress and where its codes go. A null destination is sent nowhere on purpose:
   * a decoy's email code (C2-01 AC3); a decoy's SMS code still goes to the phone given (review A1).
   */
  readonly signup?: {
    readonly id: string;
    readonly to: { readonly email: string | null; readonly phone: string | null } | null;
  };
  readonly channel: OtpChannel;
  readonly purpose: OtpPurpose;
  readonly meta: AuditRequestMeta;
}

export interface VerifyOtpInput {
  readonly challengeId: string;
  readonly code: string;
  readonly meta: AuditRequestMeta;
}

type OtpSetting =
  | 'security.otp_ttl_seconds'
  | 'security.otp_max_attempts'
  | 'security.otp_resend_seconds'
  | 'security.otp_max_per_hour';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOUR_MS = 3_600_000;

const EMAIL_COPY: Record<OtpPurpose, { subject: MessageKey; text: MessageKey; tag: string }> = {
  SIGNUP: {
    subject: 'auth.email.otp.signup.subject',
    text: 'auth.email.otp.signup.text',
    tag: 'auth.otp.signup',
  },
  PASSWORD_RESET: {
    subject: 'auth.email.otp.reset.subject',
    text: 'auth.email.otp.reset.text',
    tag: 'auth.otp.reset',
  },
};

/**
 * OQ-147: one secret (OTP_CODE_KEY) gives a separate key per use, so a code hash and an email hash are
 * never made with the same key. Throws for a secret shorter than 32 characters.
 */
export function deriveKey(
  secret: string,
  purpose: 'otp-code' | 'signup-email-hash' | 'pwreset-link',
): string {
  if (secret.length < 32) throw new Error('OTP_CODE_KEY must be at least 32 characters');
  return createHmac('sha256', secret).update(`nexus:${purpose}:v1`).digest('hex');
}

function codeHash(key: string, challengeId: string, code: string): string {
  if (key.length < 32) throw new Error('the one-time code key must be at least 32 characters');
  return createHmac('sha256', key).update(`${challengeId}:${code}`).digest('hex');
}

const sameHash = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

async function setting(deps: Pick<OtpDeps, 'settings'>, key: OtpSetting): Promise<number> {
  const value = await deps.settings?.get(key);
  return typeof value === 'number' ? value : settingDefault(key);
}

/** The API acting for the request (sign-up and reset have no signed-in person yet). */
const systemCtx = (tenantId: string) => ({ tenantId, actorType: 'SYSTEM', actorId: null }) as const;

export async function issueOtp(
  trx: Transaction<unknown>,
  input: IssueOtpInput,
  deps: OtpDeps,
): Promise<{ challengeId: string }>;
export async function issueOtp(
  trx: Transaction<unknown>,
  input: IssueOtpInput,
  deps: OtpDeps,
  options: { deferSend: true },
): Promise<{ challengeId: string; send: () => Promise<void> }>;
export async function issueOtp(
  trx: Transaction<unknown>,
  input: IssueOtpInput,
  deps: OtpDeps,
  options: { deferSend?: boolean } = {},
): Promise<{ challengeId: string; send?: () => Promise<void> }> {
  const { tenantId, channel, purpose, meta } = input;
  const accountId = input.accountId ?? null;
  const signupId = input.signup?.id ?? null;
  if ((accountId === null) === (signupId === null)) {
    throw new Error('issueOtp needs exactly one of accountId and signup');
  }
  // Rows of this person (account) or this sign-up.
  const subject = accountId
    ? sql`account_id = ${accountId}::uuid`
    : sql`signup_id = ${signupId}::uuid`;
  const at = (deps.now ?? (() => new Date()))();
  const ttlMs = (await setting(deps, 'security.otp_ttl_seconds')) * 1000;
  const resendMs = (await setting(deps, 'security.otp_resend_seconds')) * 1000;
  const maxPerHour = await setting(deps, 'security.otp_max_per_hour');

  // One code at a time per person and channel: two resends at once cannot both pass the checks.
  await sql`select pg_advisory_xact_lock(hashtextextended(${`otp:${accountId ?? `signup:${signupId}`}:${channel}`}, 0))`.execute(
    trx,
  );
  const { rows: recent } = await sql<{ created_at: Date; n: number }>`
    select max(created_at) as created_at, count(*)::int as n from identity.otp_challenge
    where tenant_id = ${tenantId}::uuid and ${subject}
      and channel = ${channel} and created_at > ${new Date(at.getTime() - HOUR_MS)}`.execute(trx);
  const last = recent[0]?.created_at ?? null;
  if (last && at.getTime() - last.getTime() < resendMs) throw new AppError('RATE_LIMITED');
  if ((recent[0]?.n ?? 0) >= maxPerHour) {
    console.error(
      JSON.stringify({
        level: 'error',
        alert: 'otp.hourly_cap',
        msg: 'too many one-time codes for one account and channel in an hour',
        accountId,
        signupId,
        tenantId,
        channel,
        requestId: meta.requestId,
      }),
    );
    throw new AppError('RATE_LIMITED');
  }

  let to: string | null | undefined;
  if (accountId) {
    const { rows: accounts } = await sql<{ email_ci: string; phone_e164: string | null }>`
      select email_ci, phone_e164 from identity.user_account
      where id = ${accountId}::uuid and tenant_id = ${tenantId}::uuid`.execute(trx);
    to = channel === 'EMAIL' ? accounts[0]?.email_ci : accounts[0]?.phone_e164;
  } else {
    const dest = input.signup?.to ?? null;
    // A null destination is a decoy channel: nowhere to send to, on purpose.
    to = dest === null ? null : channel === 'EMAIL' ? dest.email : dest.phone;
  }
  const decoy = !accountId && to === null;
  const brand = await tenantBrandName(trx, tenantId);
  if ((!to && !decoy) || !brand) throw new AppError('PROVIDER_UNAVAILABLE');

  // Only the newest code of a channel and purpose works.
  await sql`update identity.otp_challenge set status = 'DEAD'
    where tenant_id = ${tenantId}::uuid and ${subject}
      and channel = ${channel} and purpose = ${purpose} and status = 'PENDING'`.execute(trx);

  const challengeId = randomUUID();
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await sql`
    insert into identity.otp_challenge
      (id, tenant_id, account_id, signup_id, channel, purpose, code_hash, expires_at, created_at)
    values (${challengeId}::uuid, ${tenantId}::uuid, ${accountId}::uuid, ${signupId}::uuid,
            ${channel}, ${purpose},
            ${codeHash(deps.codeKey, challengeId, code)}, ${new Date(at.getTime() + ttlMs)}, ${at})`.execute(
    trx,
  );
  // Never the code or its hash.
  await recordAudit(trx as Transaction<AuditDb>, systemCtx(tenantId), meta, {
    action: 'auth.otp.issued',
    targetType: 'otp_challenge',
    targetId: challengeId,
    after: { accountId, signupId, channel, purpose },
  });

  const reference = `otp:${challengeId}:1`;
  const send = async (): Promise<void> => {
    if (decoy || !to) return;
    await deliver(deps, { channel, purpose, to, brand, code, ttlMs, reference });
  };
  if (options.deferSend) return { challengeId, send };
  await send();
  return { challengeId };
}

/** Sends one code; a failure is logged without the message and becomes PROVIDER_UNAVAILABLE. */
async function deliver(
  deps: Pick<OtpDeps, 'email' | 'sms'>,
  m: {
    channel: OtpChannel;
    purpose: OtpPurpose;
    to: string;
    brand: string;
    code: string;
    ttlMs: number;
    reference: string;
  },
): Promise<void> {
  const { channel, purpose, to, brand, code, ttlMs, reference } = m;
  try {
    if (channel === 'EMAIL') {
      const copy = EMAIL_COPY[purpose];
      const values = { brand, code, minutes: String(Math.ceil(ttlMs / 60_000)) };
      await deps.email.send({
        to,
        fromName: brand,
        subject: t(copy.subject, values),
        text: t(copy.text, values),
        tag: copy.tag,
        reference,
      });
    } else {
      await deps.sms.send({
        to,
        text: t('auth.sms.code', { brand, code }),
        senderId: smsSenderId(brand),
        reference,
      });
    }
  } catch (error) {
    // Nothing about the message or the code is logged. Not deferred: the caller's transaction rolls
    // back, so no challenge is left that nobody could answer. Deferred: the code stays and can be
    // sent again after the resend wait.
    console.error(
      JSON.stringify({
        level: 'error',
        msg: 'one-time code not delivered',
        channel,
        name: error instanceof Error ? error.name : typeof error,
      }),
    );
    throw new AppError('PROVIDER_UNAVAILABLE');
  }
}

/**
 * Checks a code. A wrong answer counts an attempt (and locks the challenge at
 * `security.otp_max_attempts`), and writes an audit event, all in `trx`.
 *
 * **Callers must commit `trx` after a WRONG, LOCKED or EXPIRED result:** they must not throw inside
 * the same transaction to refuse, or the rollback undoes the attempt count, the lock and the audit
 * row, and codes could be guessed without limit. Return the outcome out of `withTenant` and answer
 * (or throw) after it has committed.
 */
export async function verifyOtp(
  trx: Transaction<unknown>,
  input: VerifyOtpInput,
  deps: Pick<OtpDeps, 'codeKey' | 'settings' | 'now'>,
): Promise<OtpOutcome> {
  const { challengeId, code, meta } = input;
  if (!UUID.test(challengeId)) return 'WRONG';
  const at = (deps.now ?? (() => new Date()))();
  const maxAttempts = await setting(deps, 'security.otp_max_attempts');
  // One answer at a time per challenge: parallel guesses cannot beat the attempt limit.
  const { rows } = await sql<{
    tenant_id: string;
    status: string;
    attempts: number;
    expires_at: Date;
    code_hash: string;
  }>`
    select tenant_id, status, attempts, expires_at, code_hash from identity.otp_challenge
    where id = ${challengeId}::uuid
    for update`.execute(trx);
  const row = rows[0];
  // Unknown here (or another tenant's): the same answer as a wrong code, and nothing to count.
  if (!row) return 'WRONG';
  if (row.status === 'LOCKED') return 'LOCKED';
  if (row.status !== 'PENDING' || row.expires_at <= at) return 'EXPIRED';

  const audit = (action: string, after?: unknown) =>
    recordAudit(trx as Transaction<AuditDb>, systemCtx(row.tenant_id), meta, {
      action,
      targetType: 'otp_challenge',
      targetId: challengeId,
      ...(after ? { after } : {}),
    });
  if (/^\d{6}$/.test(code) && sameHash(codeHash(deps.codeKey, challengeId, code), row.code_hash)) {
    await sql`update identity.otp_challenge set status = 'VERIFIED', verified_at = ${at}
      where id = ${challengeId}::uuid`.execute(trx);
    await audit('auth.otp.verified');
    return 'OK';
  }
  const attempts = row.attempts + 1;
  const locked = attempts >= maxAttempts;
  await sql`update identity.otp_challenge
    set attempts = ${attempts}, status = ${locked ? 'LOCKED' : 'PENDING'}
    where id = ${challengeId}::uuid`.execute(trx);
  await audit(locked ? 'auth.otp.locked' : 'auth.otp.failed', { attempts });
  return 'WRONG';
}

/**
 * True when the challenge was already answered with this very code (a repeated request after a lost
 * answer). Checks only; counts nothing and changes nothing.
 */
export async function verifiedCodeMatches(
  trx: Transaction<unknown>,
  challengeId: string,
  code: string,
  deps: Pick<OtpDeps, 'codeKey'>,
): Promise<boolean> {
  if (!UUID.test(challengeId)) return false;
  const { rows } = await sql<{ code_hash: string; status: string }>`
    select code_hash, status from identity.otp_challenge where id = ${challengeId}::uuid`.execute(
    trx,
  );
  const row = rows[0];
  return (
    row?.status === 'VERIFIED' && sameHash(row.code_hash, codeHash(deps.codeKey, challengeId, code))
  );
}
