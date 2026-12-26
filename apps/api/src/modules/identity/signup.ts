// story: C2-01, C2-02 (type choice) · 04a C2-01 AC1–AC3 · 11 §3.2 (/me/signup, /me/verify-otp) · BR-SE-02
// · OQ-38, OQ-105, OQ-140..OQ-147 · Review Focus 1 · rules 3, 4, 10, 11
// Sign-up through the API (BFF, as /v1/me/login does). The tenant comes from the hostname; the API
// acts as SYSTEM in that tenant. A sign-up is a row of its own (identity.signup, OQ-145): its id is
// the signupId, and the account and customer are made only when both codes are verified.
//   signup()            counts the attempt (per IP and per email, 429 over the limits), checks the
//                       form (phone, sending country, the Terms and Privacy notice in force, password
//                       policy), expires stale sign-ups, then:
//                       - the sign-up row is written and committed first (OQ-156), so a login made
//                         next can always be found again from it;
//                       - new email: makes the Supabase login under a per-sign-up alias (outside
//                         any transaction), then fills in the row and makes both codes in one
//                         transaction, and sends the codes after the commit;
//                       - email with an account: a decoy sign-up with the same two codes. Its SMS
//                         code goes to the phone given and verifies as usual (review A1, so the
//                         phone tells nothing); its email code goes to nobody, so it can never
//                         finish; the owner gets a note that someone tried (C2-01 AC3).
//                       Both answer { signupId }; resend and verify then behave the same for both.
//                       An unfinished sign-up never blocks a later one for the same email (OQ-145).
//   verifySignupCode()  checks a code (the outcome is committed before any refusal, verifyOtp's
//                       contract); once both are verified, completes: the login gets the real alias,
//                       then the INVITED account, the REGISTERED customer, the acceptances, and
//                       INVITED -> ACTIVE (state machine, audit, outbox) in one transaction (OQ-105).
//   resendSignupCode()  a new code for the sign-up (BR-SE-02 limits), real or decoy alike.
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
import { issueOtp, verifiedCodeMatches, verifyOtp, type OtpChannel, type OtpDeps } from './otp';
import { checkPassword } from './password-policy';
import { normalisePhone } from './phone';

/** Supabase Auth's admin API (packages/db/admin implements it; only the API entry point wires it). */
export interface AuthAdminPort {
  createUser(email: string, password: string): Promise<{ id: string }>;
  /** Moves a login to another (alias) email; a taken email throws an error with status 422. */
  updateUserEmail(id: string, email: string): Promise<void>;
  /** The login with exactly this email, or null. */
  findUserIdByEmail(email: string): Promise<string | null>;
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
  /** OQ-147: keys the email hash of the attempt counter (not the code key). */
  readonly emailHashKey: string;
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
/** Stale sign-ups expired per call (their logins are removed), so one request stays short. */
const EXPIRE_BATCH = 10;
const system = (tenantId: string): TenantContext => ({
  tenantId,
  actorType: 'SYSTEM',
  actorId: null,
});

type SignupSetting =
  | 'security.pwd'
  | 'security.signup_per_ip_hour'
  | 'security.signup_per_email_hour'
  | 'security.signup_pending_hours';

async function numberSetting(
  deps: Pick<SignupDeps, 'settings'>,
  key: SignupSetting,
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

const logError = (msg: string, error: unknown, extra: Record<string, unknown> = {}) =>
  console.error(
    JSON.stringify({
      level: 'error',
      msg,
      ...extra,
      name: error instanceof Error ? error.name : typeof error,
    }),
  );

/** The login of an unfinished sign-up: an alias of its own, so it never holds the real one (OQ-145). */
const pendingAlias = (deps: SignupDeps, tenantId: string, signupId: string) =>
  loginAlias(tenantId, `signup-${signupId}@pending.invalid`, deps.aliasKey, deps.platformDomain);

/** OQ-142: a login that could not be removed is logged with its id, for Ops to find. */
async function removeLogin(deps: SignupDeps, authUserId: string, tenantId: string): Promise<void> {
  await deps.authAdmin.deleteUser(authUserId).catch((e: unknown) => {
    logError('sign-up: could not delete an auth user', e, {
      alert: 'signup.orphan_auth_user',
      authUserId,
      tenantId,
    });
  });
}

async function sendAll(sends: readonly (() => Promise<void>)[]): Promise<void> {
  for (const send of sends) {
    // Already logged without the message; the person can ask again after the resend wait.
    await send().catch(() => undefined);
  }
}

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
  const emailHash = createHmac('sha256', deps.emailHashKey).update(email).digest('hex');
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

  // (3) Stale sign-ups of this tenant expire, and their logins go (OQ-145).
  await expireStale(deps, ctx, now);

  // (4) Does the email have an account? Read before any network call; completion re-checks.
  const existing = await withTenant(deps.db, ctx, async (trx) => {
    const { rows } = await sql<{ id: string }>`
      select id from identity.user_account
      where tenant_id = ${tenantId}::uuid and actor_type = 'CUSTOMER' and email_ci = ${email}`.execute(
      trx,
    );
    return rows[0]?.id ?? null;
  });

  const signupId = randomUUID();
  const expiresAt = new Date(
    now.getTime() + (await numberSetting(deps, 'security.signup_pending_hours')) * HOUR_MS,
  );
  const real = existing === null;
  // (5) The row first, committed (OQ-156): if the API stops right after making the login, the
  // login is still found from the row (its alias comes from the sign-up id) and removed at expiry.
  await withTenant(deps.db, ctx, async (trx) => {
    await sql`
      insert into identity.signup
        (id, tenant_id, decoy, email_ci, phone_e164, customer_type, residence_country,
         marketing_consent, legal_document_ids, auth_user_id, expires_at, created_at)
      values (${signupId}::uuid, ${tenantId}::uuid, ${!real},
              ${real ? email : null}, ${phone},
              ${real ? input.type : null}, ${real ? input.residenceCountry : null},
              ${real ? input.marketingConsent : null},
              ${real ? [legal.terms.id, legal.privacy.id] : null}::uuid[],
              null, ${expiresAt}, ${now})`.execute(trx);
    await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
      action: real ? 'auth.signup.started' : 'auth.signup.duplicate',
      targetType: real ? 'signup' : 'account',
      targetId: existing ?? signupId,
      after: real ? { type: input.type, residenceCountry: input.residenceCountry } : { signupId },
    });
  });
  let authUserId: string | null = null;
  try {
    // (6) The login, outside any transaction (no network call while a lock is held), under an
    // alias of this sign-up; it is removed again if a later step fails.
    if (real) {
      authUserId = (
        await deps.authAdmin.createUser(pendingAlias(deps, tenantId, signupId), input.password)
      ).id;
    }
    const sends = await withTenant(deps.db, ctx, async (trx) => {
      if (authUserId) {
        await sql`update identity.signup set auth_user_id = ${authUserId}::uuid
          where id = ${signupId}::uuid`.execute(trx);
      }
      // A decoy's SMS code goes to the phone given, like any other (review A1); its email code
      // goes nowhere.
      const to = { email: real ? email : null, phone };
      const out: (() => Promise<void>)[] = [];
      for (const channel of ['EMAIL', 'SMS'] as const) {
        const { send } = await issueOtp(
          trx,
          { tenantId, signup: { id: signupId, to }, channel, purpose: 'SIGNUP', meta },
          deps,
          { deferSend: true },
        );
        out.push(send);
      }
      if (!real) out.push(() => tellOwner(deps, tenantId, email));
      return out;
    });
    // After the commit: a lost message can be asked for again after the resend wait.
    await sendAll(sends);
  } catch (error) {
    if (authUserId) await removeLogin(deps, authUserId, tenantId);
    // Review R1: Auth may have made the login even though its answer was lost; it is found by
    // the alias this sign-up gave it.
    else if (real) await removeLoginByAlias(deps, tenantId, signupId);
    await closeFailed(deps, ctx, signupId);
    throw error;
  }
  return { signupId };
}

/**
 * OQ-156: the login of a sign-up whose id never reached the row, found by its pending alias and
 * removed. A lookup that fails is logged for Ops (`signup.orphan_auth_user`, with the sign-up id).
 */
async function removeLoginByAlias(
  deps: SignupDeps,
  tenantId: string,
  signupId: string,
): Promise<void> {
  let login: string | null;
  try {
    login = await deps.authAdmin.findUserIdByEmail(pendingAlias(deps, tenantId, signupId));
  } catch (e) {
    logError('sign-up: could not look up the login of a sign-up', e, {
      alert: 'signup.orphan_auth_user',
      signupId,
      tenantId,
    });
    return;
  }
  if (login) await removeLogin(deps, login, tenantId);
}

/** OQ-156: a sign-up whose later steps failed is closed, so it can never be finished. */
async function closeFailed(deps: SignupDeps, ctx: TenantContext, signupId: string): Promise<void> {
  await withTenant(deps.db, ctx, (trx) =>
    sql`update identity.signup set status = 'EXPIRED'
      where id = ${signupId}::uuid and status = 'PENDING'`.execute(trx),
  ).catch((e: unknown) => {
    // It expires by itself after security.signup_pending_hours.
    logError('sign-up: could not close a failed sign-up', e, { signupId });
  });
}

/** C2-01 AC3: the owner of an existing account hears that someone tried to sign up with it. */
async function tellOwner(deps: SignupDeps, tenantId: string, email: string): Promise<void> {
  const brand =
    (await withTenant(deps.db, system(tenantId), (trx) => tenantBrandName(trx, tenantId))) ?? '';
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

/** OQ-145: pending sign-ups past their time expire; their logins are removed after the commit. */
async function expireStale(deps: SignupDeps, ctx: TenantContext, now: Date): Promise<void> {
  const expired = await withTenant(deps.db, ctx, async (trx) => {
    const { rows } = await sql<{ id: string; decoy: boolean; auth_user_id: string | null }>`
      update identity.signup set status = 'EXPIRED'
      where id in (select id from identity.signup
                   where tenant_id = ${ctx.tenantId}::uuid and status = 'PENDING'
                     and expires_at < ${now}
                   order by expires_at limit ${EXPIRE_BATCH} for update skip locked)
      returning id, decoy, auth_user_id`.execute(trx);
    return rows;
  });
  for (const row of expired) {
    if (row.auth_user_id) {
      await removeLogin(deps, row.auth_user_id, ctx.tenantId);
    } else if (!row.decoy) {
      // OQ-156: the API stopped between making the login and filling in the row; the login is
      // found by the alias the sign-up id gives it.
      await removeLoginByAlias(deps, ctx.tenantId, row.id);
    }
  }
}

interface SignupRow {
  readonly id: string;
  readonly decoy: boolean;
  readonly status: 'PENDING' | 'COMPLETED' | 'EXPIRED' | 'SUPERSEDED';
  readonly email_ci: string | null;
  readonly phone_e164: string | null;
  readonly customer_type: 'INDIVIDUAL' | 'BUSINESS' | null;
  readonly residence_country: string | null;
  readonly marketing_consent: boolean | null;
  readonly legal_document_ids: string[] | null;
  readonly auth_user_id: string | null;
  readonly expires_at: Date;
}

async function signupRow(trx: Transaction<unknown>, signupId: string): Promise<SignupRow | null> {
  const { rows } = await sql<SignupRow>`
    select id, decoy, status, email_ci, phone_e164, customer_type, residence_country,
           marketing_consent, legal_document_ids, auth_user_id, expires_at
    from identity.signup where id = ${signupId}::uuid`.execute(trx);
  return rows[0] ?? null;
}

/** The sign-up channels verified so far. */
async function progressOf(trx: Transaction<unknown>, signupId: string): Promise<SignupProgress> {
  const { rows } = await sql<{ channel: OtpChannel }>`
    select distinct channel from identity.otp_challenge
    where signup_id = ${signupId}::uuid and purpose = 'SIGNUP' and status = 'VERIFIED'`.execute(
    trx,
  );
  const done = new Set(rows.map((r) => r.channel));
  return { emailVerified: done.has('EMAIL'), phoneVerified: done.has('SMS') };
}

export async function verifySignupCode(
  deps: SignupDeps,
  hooks: SignupHooks,
  input: { signupId: string; channel: OtpChannel; code: string },
  host: string,
  meta: AuditRequestMeta,
): Promise<SignupProgress> {
  const tenantId = await tenantOf(deps.db, host);
  const ctx = system(tenantId);
  const now = (deps.now ?? (() => new Date()))();
  // The outcome leaves withTenant before any refusal is thrown: a wrong try, the lock and their
  // audit rows must commit (verifyOtp's contract), or codes could be guessed without limit.
  const result = await withTenant(deps.db, ctx, async (trx) => {
    if (!UUID.test(input.signupId)) return { outcome: 'WRONG' as const };
    // One answer at a time per sign-up: the email and SMS codes at the same moment cannot both
    // miss the other's result and leave the sign-up unfinished.
    await sql`select pg_advisory_xact_lock(hashtextextended(${`signup-verify:${input.signupId}`}, 0))`.execute(
      trx,
    );
    const row = await signupRow(trx, input.signupId);
    if (!row) return { outcome: 'WRONG' as const };
    if (row.status === 'EXPIRED' || (row.status === 'PENDING' && row.expires_at < now)) {
      return { outcome: 'EXPIRED' as const };
    }
    const { rows } = await sql<{ id: string; status: string }>`
      select id, status from identity.otp_challenge
      where signup_id = ${row.id}::uuid and channel = ${input.channel} and purpose = 'SIGNUP'
      order by created_at desc limit 1`.execute(trx);
    const challenge = rows[0];
    if (!challenge) return { outcome: 'WRONG' as const };
    if (challenge.status === 'VERIFIED') {
      // A repeated request after a lost answer: only the same right code says so again.
      if (!(await verifiedCodeMatches(trx, challenge.id, input.code, deps))) {
        return { outcome: 'WRONG' as const };
      }
    } else {
      const outcome = await verifyOtp(
        trx,
        { challengeId: challenge.id, code: input.code, meta },
        deps,
      );
      if (outcome !== 'OK') return { outcome };
    }
    const progress = await progressOf(trx, row.id);
    const complete = progress.emailVerified && progress.phoneVerified && row.status === 'PENDING';
    return { outcome: 'OK' as const, progress, row: complete && !row.decoy ? row : null };
  });
  switch (result.outcome) {
    case 'OK':
      if (result.row) await completeSignup(deps, hooks, ctx, meta, result.row);
      return result.progress;
    case 'EXPIRED':
      throw new AppError('CODE_EXPIRED');
    case 'LOCKED':
      throw new AppError('CODE_LOCKED');
    default:
      throw new AppError('CODE_INVALID');
  }
}

/** Review A3: true when this login belongs to another sign-up that is still open. */
async function loginInProgress(deps: SignupDeps, ctx: TenantContext, authUserId: string) {
  return withTenant(deps.db, ctx, async (trx) => {
    const { rows } = await sql<{ n: number }>`
      select count(*)::int as n from identity.signup
      where auth_user_id = ${authUserId}::uuid and status = 'PENDING'
        and expires_at > now()`.execute(trx);
    return (rows[0]?.n ?? 0) > 0;
  });
}

/** True when a user_account uses this login. */
async function loginHasAccount(deps: SignupDeps, ctx: TenantContext, authUserId: string) {
  return withTenant(deps.db, ctx, async (trx) => {
    const { rows } = await sql<{ n: number }>`
      select count(*)::int as n from identity.user_account
      where auth_user_id = ${authUserId}::uuid`.execute(trx);
    return (rows[0]?.n ?? 0) > 0;
  });
}

const isTaken = (error: unknown) =>
  error instanceof Error && 'status' in error && (error as { status: unknown }).status === 422;

/**
 * OQ-105, OQ-145: both codes verified. The login moves to the real alias (a network call, before the
 * transaction), then the account, the customer, the acceptances and INVITED -> ACTIVE are written in
 * one transaction. Repeating it is safe: a finished sign-up is skipped under the email lock.
 */
async function completeSignup(
  deps: SignupDeps,
  hooks: SignupHooks,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  row: SignupRow,
): Promise<void> {
  const tenantId = ctx.tenantId;
  const email = row.email_ci ?? '';
  // Codes are made only after the login is filled in (OQ-156), so this is always set here.
  if (!row.auth_user_id) throw new AppError('PROVIDER_UNAVAILABLE');
  const authUserId = row.auth_user_id;
  const realAlias = loginAlias(tenantId, email, deps.aliasKey, deps.platformDomain);
  const backToPending = (alert: string) =>
    deps.authAdmin
      .updateUserEmail(authUserId, pendingAlias(deps, tenantId, row.id))
      .catch((e: unknown) =>
        logError('sign-up: could not return a login to its pending alias', e, {
          alert,
          authUserId,
          tenantId,
        }),
      );
  try {
    await deps.authAdmin.updateUserEmail(authUserId, realAlias);
  } catch (error) {
    if (!isTaken(error)) throw error;
    // OQ-142, OQ-157: the real alias is taken. Who holds it decides.
    const holder = await deps.authAdmin.findUserIdByEmail(realAlias);
    if (holder === null) {
      // Taken, yet no login has it: nothing to judge by, so give up nothing. The codes stay
      // verified and the same code finishes the sign-up later (review A2).
      logError('sign-up: the email alias is taken but no login holds it', error, {
        alert: 'signup.alias_unresolved',
        authUserId,
        tenantId,
      });
      await backToPending('signup.alias_unresolved');
      throw new AppError('PROVIDER_UNAVAILABLE');
    }
    if (holder !== authUserId) {
      // A login with an account: the email has finished signing up.
      if (await loginHasAccount(deps, ctx, holder)) {
        await supersede(deps, ctx, row.id, authUserId);
        return;
      }
      // Another sign-up still open is finishing with it (review A3): never delete it; this one
      // can try again with the same code.
      if (await loginInProgress(deps, ctx, holder)) throw new AppError('INVALID_STATE_TRANSITION');
      // An orphan of an earlier failure: remove it and try again.
      await deps.authAdmin.deleteUser(holder);
      await deps.authAdmin.updateUserEmail(authUserId, realAlias);
    }
  }

  try {
    const superseded = await withTenant(deps.db, ctx, async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtextextended(${`signup:${tenantId}:${email}`}, 0))`.execute(
        trx,
      );
      const fresh = await signupRow(trx, row.id);
      if (fresh?.status !== 'PENDING') return false;
      const { rows: taken } = await sql<{ id: string }>`
        select id from identity.user_account
        where tenant_id = ${tenantId}::uuid and actor_type = 'CUSTOMER' and email_ci = ${email}`.execute(
        trx,
      );
      if (taken[0]) return true;

      const accountId = randomUUID();
      await sql`select identity.create_customer_account(${accountId}::uuid, ${authUserId}::uuid,
        ${email}, ${row.phone_e164})`.execute(trx);
      await hooks.registerCustomer(trx, ctx, meta, {
        accountId,
        type: row.customer_type ?? 'INDIVIDUAL',
        residenceCountry: row.residence_country ?? '',
        marketingConsent: row.marketing_consent ?? false,
      });
      await recordAcceptance(trx, ctx, accountId, row.legal_document_ids ?? [], meta.ip);
      await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
        action: 'auth.signup',
        targetType: 'account',
        targetId: accountId,
        after: {
          signupId: row.id,
          type: row.customer_type,
          residenceCountry: row.residence_country,
        },
      });
      await activate(trx, ctx, meta, accountId, row.id);
      await sql`update identity.signup set status = 'COMPLETED', account_id = ${accountId}::uuid,
        completed_at = now() where id = ${row.id}::uuid`.execute(trx);
      return false;
    });
    if (superseded) await supersede(deps, ctx, row.id, authUserId);
  } catch (error) {
    // Put the login back under its pending alias, so the email's alias is free for a retry.
    await backToPending('signup.orphan_auth_user');
    throw error;
  }
}

/** Another sign-up for the email finished first: this one stops and its login goes. */
async function supersede(
  deps: SignupDeps,
  ctx: TenantContext,
  signupId: string,
  authUserId: string,
): Promise<void> {
  await withTenant(deps.db, ctx, (trx) =>
    sql`update identity.signup set status = 'SUPERSEDED'
      where id = ${signupId}::uuid and status = 'PENDING'`.execute(trx),
  );
  await removeLogin(deps, authUserId, ctx.tenantId);
}

/** OQ-105: the new account moves INVITED -> ACTIVE (once), with audit and the outbox event. */
async function activate(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  accountId: string,
  signupId: string,
): Promise<void> {
  const transition = accountTransition('INVITED', 'ACTIVE');
  const { rows: done } = await sql<{ version: number | null }>`
    select identity.activate_customer_account(${accountId}::uuid, 0, ${signupId}::uuid) as version`.execute(
    trx,
  );
  const version = done[0]?.version;
  if (version === null || version === undefined) throw new AppError('CONFLICT_VERSION');
  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action: 'identity.account.activate',
    targetType: 'account',
    targetId: accountId,
    before: { status: transition.from, version: 0 },
    after: { status: transition.to, version },
  });
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${ctx.tenantId}::uuid, 'account', ${accountId}, ${transition.event},
            ${JSON.stringify({ accountId, from: transition.from, to: transition.to })}::jsonb)`.execute(
    trx,
  );
}

/**
 * A new code for the sign-up. Real and decoy sign-ups go through the same limits (429 inside the
 * resend wait or over the hourly cap); an unknown, finished or expired sign-up, or a channel already
 * verified, is a quiet no-op.
 */
export async function resendSignupCode(
  deps: SignupDeps,
  input: { signupId: string; channel: OtpChannel },
  host: string,
  meta: AuditRequestMeta,
): Promise<void> {
  const tenantId = await tenantOf(deps.db, host);
  if (!UUID.test(input.signupId)) return;
  const now = (deps.now ?? (() => new Date()))();
  const send = await withTenant(deps.db, system(tenantId), async (trx) => {
    const row = await signupRow(trx, input.signupId);
    if (row?.status !== 'PENDING' || row.expires_at < now) return null;
    const progress = await progressOf(trx, row.id);
    if (input.channel === 'EMAIL' ? progress.emailVerified : progress.phoneVerified) return null;
    // A decoy's SMS code goes to the phone given (review A1); its email code goes nowhere.
    const to = { email: row.decoy ? null : row.email_ci, phone: row.phone_e164 };
    const issued = await issueOtp(
      trx,
      { tenantId, signup: { id: row.id, to }, channel: input.channel, purpose: 'SIGNUP', meta },
      deps,
      { deferSend: true },
    );
    return issued.send;
  });
  if (send) await sendAll([send]);
}
