// story: C2-01, C2-02 (type choice) · 04a C2-01 AC1–AC3 · 11 §3.2 (/me/signup, /me/verify-otp) · BR-SE-02
// · OQ-38, OQ-105, OQ-140..OQ-144 · Review Focus 1 · rules 3, 4, 10, 11
// Sign-up through the API (BFF, as /v1/me/login does). The tenant comes from the hostname; the API
// acts as SYSTEM in that tenant.
//   signup()            checks the form (sending country, password policy, phone, the terms and privacy
//                       notice in force), counts the attempt (per IP and per email, 429 over the
//                       limits), then, under a per-tenant-and-email lock, either tells the owner of an
//                       existing account that someone tried to sign up, or creates the alias login, the
//                       INVITED account, the REGISTERED customer and its link, the acceptances, and an
//                       email and an SMS code, in one transaction. Both paths answer { signupId } (an
//                       unknown id for an existing email), so the answer never says whether an email is
//                       taken (C2-01 AC3). If the database step fails the new login is deleted again.
//   verifySignupCode()  checks a code; once both codes are verified the account moves INVITED ->
//                       ACTIVE (state machine, audit history and outbox event; OQ-105). A wrong code and
//                       an unknown sign-up give the same CODE_INVALID.
//   resendSignupCode()  sends a new code (BR-SE-02 limits); an unknown or finished sign-up is a no-op.
// The password is passed only to the Auth admin API and the password policy; it is never logged,
// stored or returned.
import { accountTransition, AppError, settingDefault } from '@nexus/core';
import { sql, withTenant, type Kysely, type TenantContext, type Transaction } from '@nexus/db';
import { t } from '@nexus/i18n';
import { createHmac, randomUUID } from 'node:crypto';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import { currentLegal, recordAcceptance } from '../content';
import type { BreachedPasswordPort } from '../integrations';
import { resolveHost, tenantBrandName } from '../tenancy';
import { loginAlias, normaliseLoginEmail } from './login-alias';
import { issueOtp, verifyOtp, type OtpChannel, type OtpDeps } from './otp';
import { checkPassword } from './password-policy';
import { normalisePhone } from './phone';

/** Supabase Auth's admin API (packages/db/admin implements it; only the API entry point wires it). */
export interface AuthAdminPort {
  createUser(email: string, password: string): Promise<{ id: string }>;
  deleteUser(id: string): Promise<void>;
}

export interface SignupDeps extends OtpDeps {
  /** app_user pool (DATABASE_URL). */
  readonly db: Kysely<unknown>;
  /** OQ-38: keys the tenant-scoped alias login. */
  readonly aliasKey: string;
  readonly platformDomain: string;
  readonly breached: BreachedPasswordPort;
  readonly authAdmin: AuthAdminPort;
}

/** What sign-up needs from modules identity may not import (customers, pricing): wired by the route. */
export interface SignupHooks {
  /** The countries the tenant sends from (enabled, live corridors). */
  sendingCountries(trx: Transaction<unknown>): Promise<string[]>;
  registerCustomer(
    trx: Transaction<unknown>,
    ctx: TenantContext,
    meta: AuditRequestMeta,
    input: {
      accountId: string;
      type: 'INDIVIDUAL' | 'BUSINESS';
      residenceCountry: string;
      marketingConsent: boolean;
    },
  ): Promise<{ customerId: string }>;
}

export interface SignupInput {
  readonly type: 'INDIVIDUAL' | 'BUSINESS';
  readonly email: string;
  readonly phone: string;
  readonly password: string;
  readonly residenceCountry: string;
  readonly acceptedLegalIds: readonly string[];
  readonly marketingConsent: boolean;
}

export interface SignupProgress {
  readonly emailVerified: boolean;
  readonly phoneVerified: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOUR_MS = 3_600_000;
const system = (tenantId: string): TenantContext => ({
  tenantId,
  actorType: 'SYSTEM',
  actorId: null,
});

async function numberSetting(
  deps: Pick<SignupDeps, 'settings'>,
  key: 'security.pwd' | 'security.signup_per_ip_hour' | 'security.signup_per_email_hour',
): Promise<number> {
  const value = await deps.settings?.get(key);
  return typeof value === 'number' ? value : settingDefault(key);
}

/** The live tenant of this hostname; anything else is NOT_FOUND. */
async function tenantOf(db: Kysely<unknown>, host: string): Promise<string> {
  const tenant = await resolveHost(db, host);
  if (!tenant || tenant.status !== 'LIVE') throw new AppError('NOT_FOUND');
  return tenant.tenantId;
}

const logError = (msg: string, error: unknown) =>
  console.error(
    JSON.stringify({
      level: 'error',
      msg,
      name: error instanceof Error ? error.name : typeof error,
    }),
  );

export async function signup(
  deps: SignupDeps,
  hooks: SignupHooks,
  input: SignupInput,
  host: string,
  meta: AuditRequestMeta,
): Promise<{ signupId: string }> {
  const tenantId = await tenantOf(deps.db, host);
  const ctx = system(tenantId);
  const email = normaliseLoginEmail(input.email);
  const now = (deps.now ?? (() => new Date()))();

  // (1) Every attempt counts, valid or not, before anything else is looked at.
  const emailHash = createHmac('sha256', deps.codeKey).update(email).digest('hex');
  const perIp = await numberSetting(deps, 'security.signup_per_ip_hour');
  const perEmail = await numberSetting(deps, 'security.signup_per_email_hour');
  const over = await withTenant(deps.db, ctx, async (trx) => {
    await sql`insert into identity.signup_attempt (tenant_id, email_hash, ip, created_at)
      values (${tenantId}::uuid, ${emailHash}, ${meta.ip}::inet, ${now})`.execute(trx);
    const since = new Date(now.getTime() - HOUR_MS);
    const { rows } = await sql<{ by_email: number; by_ip: number }>`
      select count(*) filter (where email_hash = ${emailHash})::int as by_email,
             count(*) filter (where ip = ${meta.ip}::inet)::int as by_ip
      from identity.signup_attempt where tenant_id = ${tenantId}::uuid and created_at > ${since}`.execute(
      trx,
    );
    const r = rows[0];
    return (r?.by_email ?? 0) > perEmail || (meta.ip !== null && (r?.by_ip ?? 0) > perIp);
  });
  if (over) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        alert: 'signup.rate_limited',
        tenantId,
        requestId: meta.requestId,
      }),
    );
    throw new AppError('RATE_LIMITED');
  }

  // (2) The form. Field codes only; never the values.
  const fields: { path: string; code: string }[] = [];
  const phone = normalisePhone(input.phone, input.residenceCountry);
  if (!phone) fields.push({ path: 'phone', code: 'INVALID_PHONE' });
  const { countries, legal } = await withTenant(deps.db, ctx, async (trx) => ({
    countries: await hooks.sendingCountries(trx),
    legal: await currentLegal(trx, tenantId),
  }));
  if (!countries.includes(input.residenceCountry)) {
    fields.push({ path: 'residenceCountry', code: 'NOT_A_SENDING_COUNTRY' });
  }
  const accepted = new Set(input.acceptedLegalIds);
  if (accepted.size !== 2 || !accepted.has(legal.terms.id) || !accepted.has(legal.privacy.id)) {
    fields.push({ path: 'acceptedLegalIds', code: 'MUST_ACCEPT_CURRENT' });
  }
  const password = await checkPassword(input.password, {
    email,
    breached: deps.breached,
    minLength: await numberSetting(deps, 'security.pwd'),
  });
  if (!password.ok) fields.push({ path: 'password', code: password.reason });
  if (fields.length > 0 || !phone) throw new AppError('VALIDATION_FAILED', { fields });

  // (3) One sign-up at a time per tenant and email (Review Focus 1).
  let authUserId: string | null = null;
  try {
    return await withTenant(deps.db, ctx, async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtextextended(${`signup:${tenantId}:${email}`}, 0))`.execute(
        trx,
      );
      const { rows: existing } = await sql<{ id: string }>`
        select id from identity.user_account
        where tenant_id = ${tenantId}::uuid and actor_type = 'CUSTOMER' and email_ci = ${email}`.execute(
        trx,
      );
      if (existing[0]) {
        await tellOwner(trx, deps, ctx, meta, existing[0].id, email);
        return { signupId: randomUUID() };
      }

      authUserId = (
        await deps.authAdmin.createUser(
          loginAlias(tenantId, email, deps.aliasKey, deps.platformDomain),
          input.password,
        )
      ).id;
      const accountId = randomUUID();
      await sql`select identity.create_customer_account(${accountId}::uuid, ${authUserId}::uuid,
        ${email}, ${phone})`.execute(trx);
      await hooks.registerCustomer(trx, ctx, meta, {
        accountId,
        type: input.type,
        residenceCountry: input.residenceCountry,
        marketingConsent: input.marketingConsent,
      });
      await recordAcceptance(trx, ctx, accountId, [legal.terms.id, legal.privacy.id], meta.ip);
      await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
        action: 'auth.signup',
        targetType: 'account',
        targetId: accountId,
        after: {
          type: input.type,
          residenceCountry: input.residenceCountry,
          legal: { terms: legal.terms.version, privacy: legal.privacy.version },
        },
      });
      for (const channel of ['EMAIL', 'SMS'] as const) {
        await issueOtp(trx, { tenantId, accountId, channel, purpose: 'SIGNUP', meta }, deps);
      }
      return { signupId: accountId };
    });
  } catch (error) {
    if (authUserId) {
      const id: string = authUserId;
      await deps.authAdmin.deleteUser(id).catch((e: unknown) => {
        // An orphan login without an account cannot sign in (login needs an ACTIVE account), but it
        // blocks a new sign-up with this email at this tenant until removed (OQ-142).
        logError('sign-up: could not delete the auth user of a failed sign-up', e);
      });
    }
    throw error;
  }
}

/** C2-01 AC3: the owner of an existing account hears that someone tried to sign up with it. */
async function tellOwner(
  trx: Transaction<unknown>,
  deps: SignupDeps,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  accountId: string,
  email: string,
): Promise<void> {
  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action: 'auth.signup.duplicate',
    targetType: 'account',
    targetId: accountId,
  });
  const brand = (await tenantBrandName(trx, ctx.tenantId)) ?? '';
  try {
    await deps.email.send({
      to: email,
      fromName: brand,
      subject: t('auth.email.signup.exists.subject', { brand }),
      text: t('auth.email.signup.exists.text', { brand }),
      tag: 'auth.signup.exists',
      reference: `signup-exists:${randomUUID()}`,
    });
  } catch (error) {
    // The answer must look the same as a new sign-up, so a failed notice is only logged.
    logError('sign-up: existing-account notice not delivered', error);
  }
}

/** The sign-up channels verified so far. */
async function progressOf(trx: Transaction<unknown>, accountId: string): Promise<SignupProgress> {
  const { rows } = await sql<{ channel: OtpChannel }>`
    select distinct channel from identity.otp_challenge
    where account_id = ${accountId}::uuid and purpose = 'SIGNUP' and status = 'VERIFIED'`.execute(
    trx,
  );
  const done = new Set(rows.map((r) => r.channel));
  return { emailVerified: done.has('EMAIL'), phoneVerified: done.has('SMS') };
}

export async function verifySignupCode(
  deps: SignupDeps,
  input: { signupId: string; channel: OtpChannel; code: string },
  host: string,
  meta: AuditRequestMeta,
): Promise<SignupProgress> {
  const tenantId = await tenantOf(deps.db, host);
  const ctx = system(tenantId);
  // The outcome leaves withTenant before any refusal is thrown: a wrong try, the lock and their
  // audit rows must commit (verifyOtp's contract), or codes could be guessed without limit.
  const result = await withTenant(deps.db, ctx, async (trx) => {
    if (!UUID.test(input.signupId)) return { outcome: 'WRONG' as const };
    const accountId = input.signupId;
    const before = await progressOf(trx, accountId);
    const already = input.channel === 'EMAIL' ? before.emailVerified : before.phoneVerified;
    if (!already) {
      const { rows } = await sql<{ id: string }>`
        select id from identity.otp_challenge
        where account_id = ${accountId}::uuid and channel = ${input.channel} and purpose = 'SIGNUP'
        order by created_at desc limit 1`.execute(trx);
      const outcome = rows[0]
        ? await verifyOtp(trx, { challengeId: rows[0].id, code: input.code, meta }, deps)
        : 'WRONG';
      if (outcome !== 'OK') return { outcome };
    }
    const progress = await progressOf(trx, accountId);
    if (progress.emailVerified && progress.phoneVerified) await activate(trx, ctx, meta, accountId);
    return { outcome: 'OK' as const, progress };
  });
  switch (result.outcome) {
    case 'OK':
      return result.progress;
    case 'EXPIRED':
      throw new AppError('CODE_EXPIRED');
    case 'LOCKED':
      throw new AppError('CODE_LOCKED');
    default:
      throw new AppError('CODE_INVALID');
  }
}

/** OQ-105: both codes verified, the account moves INVITED -> ACTIVE (once). */
async function activate(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  accountId: string,
): Promise<void> {
  const { rows } = await sql<{ status: 'INVITED' | 'ACTIVE' | 'DISABLED'; version: number }>`
    select status, version from identity.user_account
    where id = ${accountId}::uuid and actor_type = 'CUSTOMER'`.execute(trx);
  // No row lock here (app_user has no UPDATE on accounts): the database function re-checks the
  // status and the version.
  const account = rows[0];
  if (!account || account.status !== 'INVITED') return;
  const transition = accountTransition(account.status, 'ACTIVE');
  const { rows: done } = await sql<{ version: number | null }>`
    select identity.activate_customer_account(${accountId}::uuid, ${account.version}) as version`.execute(
    trx,
  );
  const version = done[0]?.version;
  if (version === null || version === undefined) throw new AppError('CONFLICT_VERSION');
  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action: 'identity.account.activate',
    targetType: 'account',
    targetId: accountId,
    before: { status: transition.from, version: account.version },
    after: { status: transition.to, version },
  });
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${ctx.tenantId}::uuid, 'account', ${accountId}, ${transition.event},
            ${JSON.stringify({ accountId, from: transition.from, to: transition.to })}::jsonb)`.execute(
    trx,
  );
}

export async function resendSignupCode(
  deps: SignupDeps,
  input: { signupId: string; channel: OtpChannel },
  host: string,
  meta: AuditRequestMeta,
): Promise<void> {
  const tenantId = await tenantOf(deps.db, host);
  if (!UUID.test(input.signupId)) return;
  await withTenant(deps.db, system(tenantId), async (trx) => {
    const { rows } = await sql<{ status: string }>`
      select status from identity.user_account
      where id = ${input.signupId}::uuid and actor_type = 'CUSTOMER'`.execute(trx);
    if (rows[0]?.status !== 'INVITED') return;
    const progress = await progressOf(trx, input.signupId);
    if (input.channel === 'EMAIL' ? progress.emailVerified : progress.phoneVerified) return;
    await issueOtp(
      trx,
      { tenantId, accountId: input.signupId, channel: input.channel, purpose: 'SIGNUP', meta },
      deps,
    );
  });
}
