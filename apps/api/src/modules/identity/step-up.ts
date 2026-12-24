// story: P1-03 · 11 §1, §3 (🔐, STEP_UP_REQUIRED) · 13 §2 (SCA) · OQ-72, OQ-80 · rules 4, 5, 10, 11
// Step-up: before a sensitive action the person proves it is them again. A challenge is a 6-digit
// code sent to their own email (the only method in mock mode; passkey comes later). The right code
// gives a token that works once, for one person, one tenant and one exact action, for a short time.
// Only hashes of the code and the token are stored. The code and the token are never logged.
//   begin()   makes (or reuses) a challenge and sends the code;
//   verify()  checks a code, counts wrong ones, hands out the token;
//   consume() spends a token inside the transaction that does the work, so a failed action rolls
//             the spending back and the token can be used again.
import { AppError, settingDefault } from '@nexus/core';
import { sql, withTenant, type Kysely, type TenantContext, type Transaction } from '@nexus/db';
import { t } from '@nexus/i18n';
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { EmailPort } from '../integrations';
import type { SettingsService } from '../platform-settings';
import { tenantBrandName } from '../tenancy';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import { accountEmailForMessage } from './emails';

/** The ways to prove it: only a code sent to the person's email for now (passkey is later). */
export const STEP_UP_METHODS = ['otp'] as const;
export type StepUpMethod = (typeof STEP_UP_METHODS)[number];

/** What the code is for, shown in the email (13 §2 dynamic linking). Already masked: the whole
 *  account number is never in it. */
export type StepUpSummary =
  | { readonly kind: 'pay'; readonly amount: string; readonly payee: string }
  | { readonly kind: 'recipient'; readonly payee: string }
  | { readonly kind: 'release'; readonly ref: string }
  | { readonly kind: 'refund'; readonly ref: string }
  | { readonly kind: 'payout'; readonly ref: string };

type StepUpSetting =
  | 'security.stepup_ttl_seconds'
  | 'security.stepup_max_attempts'
  | 'security.stepup_max_challenges_per_hour'
  | 'security.stepup_reuse_window_seconds';

const summaryLine = (summary: StepUpSummary | undefined): string => {
  switch (summary?.kind) {
    case 'pay':
      return `${t('auth.email.stepup.summary.pay', { amount: summary.amount, payee: summary.payee })}\n\n`;
    case 'recipient':
      return `${t('auth.email.stepup.summary.recipient', { payee: summary.payee })}\n\n`;
    case 'release':
      return `${t('auth.email.stepup.summary.release', { ref: summary.ref })}\n\n`;
    case 'refund':
      return `${t('auth.email.stepup.summary.refund', { ref: summary.ref })}\n\n`;
    case 'payout':
      return `${t('auth.email.stepup.summary.payout', { ref: summary.ref })}\n\n`;
    default:
      return '';
  }
};

export interface StepUpDeps {
  /** app_user pool (DATABASE_URL). */
  readonly db: Kysely<unknown>;
  readonly email: EmailPort;
  /** Platform settings; without them the registry defaults apply. */
  readonly settings?: Pick<SettingsService, 'get'>;
  readonly now?: () => Date;
}

export interface StepUpChallenge {
  readonly challengeId: string;
  readonly methods: readonly StepUpMethod[];
}

export type VerifyOutcome =
  | { readonly kind: 'ok'; readonly token: string; readonly expiresAt: Date }
  /** Wrong code; `remaining` more tries before the challenge is dead. */
  | { readonly kind: 'wrong'; readonly remaining: number }
  /** Too many wrong codes: the challenge is dead, ask for a new one. */
  | { readonly kind: 'dead' }
  /** No such challenge for this person, or it has expired or was already answered. */
  | { readonly kind: 'unknown' };

export interface StepUpService {
  begin(
    ctx: TenantContext,
    meta: AuditRequestMeta,
    action: string,
    summary?: StepUpSummary,
  ): Promise<StepUpChallenge>;
  verify(
    ctx: TenantContext,
    meta: AuditRequestMeta,
    challengeId: string,
    code: string,
  ): Promise<VerifyOutcome>;
  /** True when `token` was a live token of this person for this action, now spent. */
  consume(
    trx: Transaction<unknown>,
    ctx: TenantContext,
    token: string,
    action: string,
  ): Promise<boolean>;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const sameHash = (a: string, b: string) => timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function createStepUp(deps: StepUpDeps): StepUpService {
  const now = deps.now ?? (() => new Date());
  const number = async (key: StepUpSetting) => {
    const value = await deps.settings?.get(key);
    return typeof value === 'number' ? value : settingDefault(key);
  };
  const actorOf = (ctx: TenantContext): string => {
    if (!ctx.actorId) throw new AppError('FORBIDDEN');
    return ctx.actorId;
  };

  return {
    async begin(ctx, meta, action, summary) {
      const accountId = actorOf(ctx);
      const at = now();
      const ttlMs = (await number('security.stepup_ttl_seconds')) * 1000;
      const reuseMs = (await number('security.stepup_reuse_window_seconds')) * 1000;
      const maxPerHour = await number('security.stepup_max_challenges_per_hour');
      const made = await withTenant(deps.db, ctx, async (trx) => {
        // Two requests for the same action at once (a double tap) share one challenge and one code:
        // the second waits here, then finds the first's open challenge and reuses it.
        await sql`select pg_advisory_xact_lock(hashtextextended(${`stepup:${accountId}:${action}`}, 0))`.execute(
          trx,
        );
        const open = await sql<{ id: string }>`
          select id from identity.step_up_challenge
          where tenant_id = ${ctx.tenantId}::uuid and account_id = ${accountId}::uuid
            and action = ${action} and status = 'PENDING' and expires_at > ${at}
            and created_at > ${new Date(at.getTime() - reuseMs)}
          order by created_at desc limit 1`.execute(trx);
        if (open.rows[0]) return { id: open.rows[0].id, send: null };
        // Guessing across challenges: a cap on new challenges per person per hour, counted under a
        // per-person lock so a burst cannot slip past it. Dead challenges count too.
        await sql`select pg_advisory_xact_lock(hashtextextended(${`stepup-cap:${accountId}`}, 0))`.execute(
          trx,
        );
        const recent = await sql<{ n: string }>`
          select count(*)::text as n from identity.step_up_challenge
          where tenant_id = ${ctx.tenantId}::uuid and account_id = ${accountId}::uuid
            and created_at > ${new Date(at.getTime() - 3_600_000)}`.execute(trx);
        if (Number(recent.rows[0]?.n ?? 0) >= maxPerHour) {
          console.error(
            JSON.stringify({
              level: 'error',
              alert: 'stepup.challenge_cap',
              msg: 'too many step-up challenges for one account in an hour',
              accountId,
              tenantId: ctx.tenantId,
              requestId: meta.requestId,
            }),
          );
          throw new AppError('RATE_LIMITED');
        }
        // An older open challenge for the same action is replaced: only the newest code works.
        await sql`update identity.step_up_challenge set status = 'DEAD'
          where tenant_id = ${ctx.tenantId}::uuid and account_id = ${accountId}::uuid
            and action = ${action} and status = 'PENDING'`.execute(trx);
        const to = await accountEmailForMessage(trx, accountId);
        const brand = await tenantBrandName(trx, ctx.tenantId);
        if (!to || !brand) throw new AppError('PROVIDER_UNAVAILABLE');
        const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
        const id = randomUUID();
        await sql`
          insert into identity.step_up_challenge
            (id, tenant_id, account_id, action, code_hash, expires_at, created_at)
          values (${id}::uuid, ${ctx.tenantId}::uuid, ${accountId}::uuid, ${action},
                  ${sha256(`${id}:${code}`)}, ${new Date(at.getTime() + ttlMs)}, ${at})`.execute(
          trx,
        );
        // Written with the challenge: never a challenge without its event. Never the code or hash.
        await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
          action: 'auth.stepup.challenge',
          targetType: 'step_up_challenge',
          targetId: id,
          after: { action, method: 'OTP' },
        });
        return { id, send: { to, brand, code, minutes: String(Math.ceil(ttlMs / 60_000)) } };
      });
      if (made.send) {
        const { to, brand, code, minutes } = made.send;
        try {
          await deps.email.send({
            to,
            fromName: brand,
            subject: t('auth.email.stepup.subject', { brand }),
            text: t('auth.email.stepup.text', {
              brand,
              code,
              minutes,
              summary: summaryLine(summary),
            }),
            tag: 'auth.stepup',
            reference: `stepup-${made.id}`,
          });
        } catch (error) {
          // Nothing about the message or the code is logged.
          console.error(
            JSON.stringify({
              level: 'error',
              msg: 'step-up code not delivered',
              name: error instanceof Error ? error.name : typeof error,
            }),
          );
          // The code never reached the person, so nobody can answer it: end the challenge, or the
          // reuse window would hand the same unanswerable one back for a minute.
          await withTenant(deps.db, ctx, (trx) =>
            sql`update identity.step_up_challenge set status = 'DEAD'
              where id = ${made.id}::uuid and status = 'PENDING'`.execute(trx),
          ).catch(() => undefined);
          throw new AppError('PROVIDER_UNAVAILABLE');
        }
      }
      return { challengeId: made.id, methods: STEP_UP_METHODS };
    },

    async verify(ctx, meta, challengeId, code) {
      const accountId = actorOf(ctx);
      const at = now();
      const maxAttempts = await number('security.stepup_max_attempts');
      const ttlMs = (await number('security.stepup_ttl_seconds')) * 1000;
      return withTenant(deps.db, ctx, async (trx): Promise<VerifyOutcome> => {
        // One answer at a time per challenge: parallel guesses cannot beat the attempt limit.
        const { rows } = await sql<{
          status: string;
          attempts: number;
          expires_at: Date;
          code_hash: string;
        }>`
          select status, attempts, expires_at, code_hash from identity.step_up_challenge
          where id = ${challengeId}::uuid and tenant_id = ${ctx.tenantId}::uuid
            and account_id = ${accountId}::uuid
          for update`.execute(trx);
        const row = rows[0];
        if (!row) return { kind: 'unknown' };
        if (row.status === 'DEAD' && row.attempts >= maxAttempts) return { kind: 'dead' };
        if (row.status !== 'PENDING' || row.expires_at <= at) return { kind: 'unknown' };
        const audit = (action: string, after?: unknown) =>
          recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
            action,
            targetType: 'step_up_challenge',
            targetId: challengeId,
            ...(after ? { after } : {}),
          });
        if (sameHash(sha256(`${challengeId}:${code}`), row.code_hash)) {
          const token = randomBytes(32).toString('base64url');
          const expiresAt = new Date(at.getTime() + ttlMs);
          await sql`update identity.step_up_challenge
            set status = 'VERIFIED', verified_at = ${at}, token_hash = ${sha256(token)},
                token_expires_at = ${expiresAt}
            where id = ${challengeId}::uuid`.execute(trx);
          await audit('auth.stepup.verified');
          return { kind: 'ok', token, expiresAt };
        }
        const attempts = row.attempts + 1;
        const dead = attempts >= maxAttempts;
        await sql`update identity.step_up_challenge
          set attempts = ${attempts}, status = ${dead ? 'DEAD' : 'PENDING'}
          where id = ${challengeId}::uuid`.execute(trx);
        await audit(dead ? 'auth.stepup.locked' : 'auth.stepup.failed', { attempts });
        return dead ? { kind: 'dead' } : { kind: 'wrong', remaining: maxAttempts - attempts };
      });
    },

    async consume(trx, ctx, token, action) {
      const accountId = actorOf(ctx);
      // Tokens are 43 characters; anything else cannot be one (and is never looked up).
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
      const at = now();
      // One statement: a token spent twice at once is spent by exactly one of the two.
      const { rows } = await sql<{ id: string }>`
        update identity.step_up_challenge set used_at = ${at}
        where token_hash = ${sha256(token)} and tenant_id = ${ctx.tenantId}::uuid
          and account_id = ${accountId}::uuid and action = ${action} and status = 'VERIFIED'
          and used_at is null and token_expires_at > ${at}
        returning id`.execute(trx);
      return rows.length === 1;
    },
  };
}
