// story: C2-05 · BR-AML-16 · BR-SE-02 · Review Focus 5 · 13 §2 · rules 4, 5, 11 · Forgot password, in
// three steps, each inside a SYSTEM withTenant() transaction for the tenant of the website's host:
//   requestPasswordReset() always ends quietly (no enumeration). For an active customer of the tenant
//       it replaces any open link, stores only the SHA-256 of the link token (30 minutes, once) and
//       queues the email in jobs.outbox_event: the worker sends `${webUrl}/forgot-password/reset#<token>`
//       (resetLinkEmail), so no provider call or provider failure shows in the answer (OQ-194). The
//       token is derived from the link id with the link key (HMAC; deriveKey(OTP_CODE_KEY,
//       'pwreset-link'), OQ-160), so it is never stored anywhere,
//       and the fragment never reaches a server log.
//   sendResetCode() checks the link and sends a one-time code to the account's phone (issueOtp,
//       purpose PASSWORD_RESET); without a phone the reset cannot be finished online (OQ-192).
//   completePasswordReset() checks the link again (row locked), the password policy, then the code.
//       A wrong or locked code is returned, not thrown, so the caller commits the attempt count, the
//       lock and the audit row before refusing (BR-SE-02). With the right code it marks the link used,
//       ends every session, records the security change (BR-AML-16 window) and an audit event; the
//       caller commits that, then storeNewPassword() sets the password (the Supabase admin client).
//       The email notice to the old channel goes after that (notifyPasswordChanged).
import { AppError, settingDefault } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { t } from '@nexus/i18n';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import type { BreachedPasswordPort, EmailMessage, EmailPort } from '../integrations';
import { tenantBrandName } from '../tenancy';
import { issueOtp, verifyOtp, type OtpDeps } from './otp';
import { checkPassword } from './password-policy';
import { recordSecurityChange } from './security-events';

/** C2-05: "email link (30 min single-use)". Story text, not a setting (OQ-190). */
export const RESET_LINK_MINUTES = 30;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** The outbox event that sends the link (route: q_notifications). */
export const PASSWORD_RESET_REQUESTED = 'auth.password_reset.requested';

/** The link token of one reset: 256 bits, from the random link id and the server key, never stored. */
/** The link token: HMAC of the link id with the link key (OQ-160), never the one-time code key. */
export const resetLinkToken = (linkKey: string, resetId: string) =>
  createHmac('sha256', linkKey).update(`pwreset-link:${resetId}`).digest('base64url');

export interface PasswordResetDeps {
  readonly otp: OtpDeps;
  readonly breached: BreachedPasswordPort;
  /** Supabase Auth admin: sets the person's new password (packages/db/admin). */
  readonly setPassword: (authUserId: string, password: string) => Promise<void>;
  /** The customer website, e.g. https://send.brand.co.uk (CUSTOMER_WEB_URL). */
  readonly webUrl: string;
  /** The link-token key: deriveKey(OTP_CODE_KEY, 'pwreset-link') (OQ-160). */
  readonly linkKey: string;
}

const now = (deps: PasswordResetDeps) => (deps.otp.now ?? (() => new Date()))();
const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');
const system = (tenantId: string): TenantContext => ({
  tenantId,
  actorType: 'SYSTEM',
  actorId: null,
});

interface OpenReset {
  id: string;
  account_id: string;
  auth_user_id: string;
  email_ci: string;
  otp_challenge_id: string | null;
}

/** The open link with this token: not used, not replaced, not expired, the account still active. */
async function openReset(
  trx: Transaction<unknown>,
  token: string,
  at: Date,
  lock: boolean,
): Promise<OpenReset> {
  if (!TOKEN.test(token)) throw new AppError('NOT_FOUND');
  const { rows } = await sql<OpenReset>`
    select r.id, r.account_id, u.auth_user_id, u.email_ci, r.otp_challenge_id
    from identity.password_reset r
    join identity.user_account u on u.id = r.account_id
    where r.token_hash = ${hashOf(token)} and r.used_at is null and r.replaced_at is null
      and r.expires_at > ${at} and u.status = 'ACTIVE' and u.actor_type = 'CUSTOMER'
    ${lock ? sql`for update of r` : sql``}`.execute(trx);
  const row = rows[0];
  // Used, replaced, expired and unknown all look the same (Review Focus 5).
  if (!row) throw new AppError('NOT_FOUND');
  return row;
}

export async function requestPasswordReset(
  trx: Transaction<unknown>,
  input: { tenantId: string; email: string; meta: AuditRequestMeta },
  deps: PasswordResetDeps,
): Promise<void> {
  const at = now(deps);
  const { rows } = await sql<{ id: string; email_ci: string }>`
    select id, email_ci from identity.user_account
    where tenant_id = ${input.tenantId}::uuid and email_ci = ${input.email.trim().toLowerCase()}
      and actor_type = 'CUSTOMER' and status = 'ACTIVE'`.execute(trx);
  const account = rows[0];
  if (!account) return;

  // One link at a time per person; a new request inside the resend wait sends nothing new.
  await sql`select pg_advisory_xact_lock(hashtextextended(${`pwreset:${account.id}`}, 0))`.execute(
    trx,
  );
  const resendMs =
    ((await deps.otp.settings?.get('security.otp_resend_seconds')) ??
      settingDefault('security.otp_resend_seconds')) * 1000;
  const { rows: recent } = await sql<{ created_at: Date }>`
    select max(created_at) as created_at from identity.password_reset
    where account_id = ${account.id}::uuid`.execute(trx);
  const last = recent[0]?.created_at;
  if (last && at.getTime() - last.getTime() < resendMs) return;

  await sql`update identity.password_reset set replaced_at = ${at}
    where account_id = ${account.id}::uuid and used_at is null and replaced_at is null`.execute(
    trx,
  );
  const id = randomUUID();
  const token = resetLinkToken(deps.linkKey, id);
  await sql`
    insert into identity.password_reset (id, tenant_id, account_id, token_hash, expires_at, created_at)
    values (${id}, ${input.tenantId}::uuid, ${account.id}::uuid, ${hashOf(token)},
            ${new Date(at.getTime() + RESET_LINK_MINUTES * 60_000)}, ${at})`.execute(trx);
  await recordAudit(trx as Transaction<AuditDb>, system(input.tenantId), input.meta, {
    action: 'auth.password_reset.requested',
    targetType: 'account',
    targetId: account.id,
  });

  // The worker sends the email (resetLinkEmail): a provider that is slow or down changes nothing here.
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${input.tenantId}::uuid, 'password_reset', ${id}::uuid, ${PASSWORD_RESET_REQUESTED},
            ${JSON.stringify({ resetId: id })}::jsonb)`.execute(trx);
}

/**
 * The link email of a queued reset, or null when there is nothing to send any more (used, replaced,
 * expired, the account no longer active). Runs as the worker (app_platform); the caller sends it
 * outside the transaction with the deterministic reference `pwreset:<id>:link`.
 */
export async function resetLinkEmail(
  trx: Transaction<unknown>,
  resetId: string,
  deps: { linkKey: string; webUrl: string; now?: () => Date },
): Promise<EmailMessage | null> {
  const at = (deps.now ?? (() => new Date()))();
  const { rows } = await sql<{ tenant_id: string; email_ci: string }>`
    select r.tenant_id, u.email_ci
    from identity.password_reset r
    join identity.user_account u on u.id = r.account_id
    where r.id = ${resetId}::uuid and r.used_at is null and r.replaced_at is null
      and r.expires_at > ${at} and u.status = 'ACTIVE' and u.actor_type = 'CUSTOMER'`.execute(trx);
  const row = rows[0];
  if (!row) return null;
  const brand = (await tenantBrandName(trx, row.tenant_id)) ?? '';
  const token = resetLinkToken(deps.linkKey, resetId);
  const link = `${deps.webUrl.replace(/\/+$/, '')}/forgot-password/reset#${token}`;
  return {
    to: row.email_ci,
    fromName: brand,
    subject: t('auth.email.passwordReset.subject', { brand }),
    text: t('auth.email.passwordReset.text', {
      brand,
      link,
      minutes: String(RESET_LINK_MINUTES),
    }),
    tag: 'auth.password_reset.link',
    reference: `pwreset:${resetId}:link`,
  };
}

export async function sendResetCode(
  trx: Transaction<unknown>,
  input: { tenantId: string; token: string; meta: AuditRequestMeta },
  deps: PasswordResetDeps,
): Promise<void> {
  const reset = await openReset(trx, input.token, now(deps), true);
  const { rows } = await sql<{ phone_e164: string | null }>`
    select phone_e164 from identity.user_account where id = ${reset.account_id}::uuid`.execute(trx);
  if (!rows[0]?.phone_e164) {
    throw new AppError('FORBIDDEN', { detail: 'No phone number on the account.' });
  }
  const { challengeId } = await issueOtp(
    trx,
    {
      tenantId: input.tenantId,
      accountId: reset.account_id,
      channel: 'SMS',
      purpose: 'PASSWORD_RESET',
      meta: input.meta,
    },
    deps.otp,
  );
  await sql`update identity.password_reset set otp_challenge_id = ${challengeId}::uuid
    where id = ${reset.id}::uuid`.execute(trx);
}

export interface CompletedReset {
  readonly ok: true;
  readonly resetId: string;
  readonly authUserId: string;
  readonly email: string;
  readonly sessionsEnded: number;
}

/** A wrong, expired or locked code: the attempt is counted, so the caller commits before refusing. */
export interface RefusedCode {
  readonly ok: false;
  readonly field: 'smsCode';
  readonly code: 'WRONG' | 'EXPIRED' | 'LOCKED';
}

const refused = (path: string, code: string) =>
  new AppError('VALIDATION_FAILED', { fields: [{ path, code }] });

/** The error a refused code answers with, thrown only after the attempt has been committed. */
export const refusedCodeError = (outcome: RefusedCode) =>
  outcome.code === 'LOCKED' ? new AppError('RATE_LIMITED') : refused(outcome.field, outcome.code);

export async function completePasswordReset(
  trx: Transaction<unknown>,
  input: {
    tenantId: string;
    token: string;
    smsCode: string;
    newPassword: string;
    meta: AuditRequestMeta;
  },
  deps: PasswordResetDeps,
): Promise<CompletedReset | RefusedCode> {
  const reset = await openReset(trx, input.token, now(deps), true);
  if (!reset.otp_challenge_id) throw refused('smsCode', 'WRONG');

  // The policy before the code, so a refused password does not spend the code.
  const minLength =
    (await deps.otp.settings?.get('security.pwd')) ?? settingDefault('security.pwd');
  const policy = await checkPassword(input.newPassword, {
    email: reset.email_ci,
    breached: deps.breached,
    minLength,
  });
  if (!policy.ok) throw refused('newPassword', policy.reason);

  // BR-SE-02: verifyOtp counts a wrong answer (and locks the code at the limit) in this transaction.
  // From here on nothing may throw for a refused code, or the count would roll back.
  const outcome = await verifyOtp(
    trx,
    { challengeId: reset.otp_challenge_id, code: input.smsCode, meta: input.meta },
    deps.otp,
  );
  if (outcome !== 'OK') {
    if (outcome === 'WRONG') {
      const { rows } = await sql<{ status: string }>`
        select status from identity.otp_challenge
        where id = ${reset.otp_challenge_id}::uuid`.execute(trx);
      // The answer that used up the last attempt says so at once: ask for a new code.
      if (rows[0]?.status === 'LOCKED') return { ok: false, field: 'smsCode', code: 'LOCKED' };
    }
    return { ok: false, field: 'smsCode', code: outcome };
  }

  const ctx = system(input.tenantId);
  await sql`update identity.password_reset set used_at = ${now(deps)}
    where id = ${reset.id}::uuid`.execute(trx);
  const { rows } = await sql<{ ended: number }>`
    select identity.end_customer_sessions(${reset.account_id}::uuid) as ended`.execute(trx);
  await recordSecurityChange(trx, ctx, reset.account_id, 'PASSWORD');
  await recordAudit(trx as Transaction<AuditDb>, ctx, input.meta, {
    action: 'auth.password_reset.completed',
    targetType: 'account',
    targetId: reset.account_id,
    after: { sessionsEnded: rows[0]?.ended ?? 0 },
  });
  return {
    ok: true,
    resetId: reset.id,
    authUserId: reset.auth_user_id,
    email: reset.email_ci,
    sessionsEnded: rows[0]?.ended ?? 0,
  };
}

/**
 * After completePasswordReset() has committed (link used, sessions ended, event, audit): the new
 * password goes to Supabase Auth. If that fails the person keeps the old password and asks for a new
 * link; no password ever changes without its sessions ending (OQ-193). Ops is alerted (ids only).
 */
export async function storeNewPassword(
  deps: Pick<PasswordResetDeps, 'setPassword'>,
  done: CompletedReset,
  newPassword: string,
  log: { tenantId: string; requestId: string },
): Promise<void> {
  try {
    await deps.setPassword(done.authUserId, newPassword);
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        alert: 'auth.password_reset.set_password_failed',
        needsOps: true,
        msg: 'the reset was committed but the new password could not be stored',
        tenantId: log.tenantId,
        resetId: done.resetId,
        requestId: log.requestId,
        name: error instanceof Error ? error.name : typeof error,
      }),
    );
    throw new AppError('PROVIDER_UNAVAILABLE');
  }
}

/** BR-AML-16: tell the old channel (the email) that the password changed. After commit; best effort. */
export async function notifyPasswordChanged(
  email: EmailPort,
  input: { to: string; brand: string; resetId: string },
): Promise<void> {
  await email.send({
    to: input.to,
    fromName: input.brand,
    subject: t('auth.email.passwordChanged.subject', { brand: input.brand }),
    text: t('auth.email.passwordChanged.text', { brand: input.brand }),
    tag: 'auth.password_reset.changed',
    reference: `pwreset:${input.resetId}:changed`,
  });
}
