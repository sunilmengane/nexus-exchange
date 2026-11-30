// story: P22-04 · 08 §9 · 17 (auth emails via the Send Email hook, OTP via the Send SMS hook) ·
// 13 §6 · rule 9 · Supabase Auth makes the codes (sign-up, password reset, re-authentication, phone
// check) and calls these two endpoints to deliver them. Customers' Supabase logins are hidden alias
// addresses (OQ-38), so the API decides who really receives each message: the account's own email,
// under the tenant's brand. Requests are signed (Standard Webhooks, 5-minute window); messages go
// out only through the messaging ports. Not in the public OpenAPI contract (Supabase is the caller).
import { smsSenderId } from '@nexus/core';
import { sql, withTenant, type Kysely } from '@nexus/db';
import { t, type MessageKey } from '@nexus/i18n';
import type { Context, Hono } from 'hono';
import { accountEmailForMessage } from '../../modules/identity';
import type { MessagingPorts } from '../../modules/integrations';
import { tenantBrandName } from '../../modules/tenancy';
import type { AppEnv } from '../context';
import { verifyStandardWebhook } from '../standard-webhook';

/** The parts of Supabase's user object the hooks use. */
export interface AuthHookUser {
  readonly id: string;
  readonly email?: string;
  readonly phone?: string;
  readonly phone_change?: string;
}

export interface MessageRecipient {
  readonly tenantId: string | null;
  /** The real address (never an alias); null when the person has none (SMS-only flows). */
  readonly email: string | null;
  readonly brandName: string;
}

/** Who really receives a message for this Supabase user; null when the user is unknown. */
export type RecipientResolver = (user: AuthHookUser) => Promise<MessageRecipient | null>;

export interface AuthHookDeps {
  /** From AUTH_HOOK_SECRET via hookSecretKey(). */
  secretKey: Buffer;
  messaging: MessagingPorts;
  recipientOf: RecipientResolver;
  nowSeconds?: () => number;
}

/** Accounts in identity.user_account: tenant accounts by their stored email, platform staff by theirs. */
export function accountRecipientResolver(db: Kysely<unknown>): RecipientResolver {
  return async (user) => {
    const { rows } = await sql<{ account_id: string; tenant_id: string | null }>`
      select account_id, tenant_id from identity.resolve_actor(${user.id}::uuid)`.execute(db);
    const account = rows[0];
    if (!account) return null;
    if (!account.tenant_id) {
      // Platform staff sign in with their real email (08 §9).
      return { tenantId: null, email: user.email ?? null, brandName: t('common.brand') };
    }
    const tenantId = account.tenant_id;
    return withTenant(db, { tenantId, actorType: 'SYSTEM', actorId: null }, async (trx) => {
      // One after the other: a transaction is one connection.
      const email = await accountEmailForMessage(trx, account.account_id);
      const brandName = await tenantBrandName(trx, tenantId);
      return brandName ? { tenantId, email, brandName } : null;
    });
  };
}

/** Supabase email_action_type -> our message. Others (e.g. email_change) are not offered yet. */
const EMAIL_MESSAGES: Record<string, { subject: MessageKey; text: MessageKey; tag: string }> = {
  signup: {
    subject: 'auth.email.signup.subject',
    text: 'auth.email.signup.text',
    tag: 'auth.signup',
  },
  recovery: {
    subject: 'auth.email.recovery.subject',
    text: 'auth.email.recovery.text',
    tag: 'auth.recovery',
  },
  reauthentication: {
    subject: 'auth.email.reauthentication.subject',
    text: 'auth.email.reauthentication.text',
    tag: 'auth.reauthentication',
  },
  magiclink: {
    subject: 'auth.email.signin.subject',
    text: 'auth.email.signin.text',
    tag: 'auth.signin',
  },
  email: {
    subject: 'auth.email.signin.subject',
    text: 'auth.email.signin.text',
    tag: 'auth.signin',
  },
};

const CODE = /^\d{6}$/;

/** Supabase hook error format: the status and message are shown to Supabase, never to a customer. */
function hookError(c: Context<AppEnv>, status: 400 | 401 | 422 | 500, message: string) {
  return c.json({ error: { http_code: status, message } }, status);
}

export function registerAuthHookRoutes(app: Hono<AppEnv>, deps?: AuthHookDeps) {
  async function verified(c: Context<AppEnv>): Promise<Record<string, unknown> | null> {
    if (!deps) return null;
    const body = await c.req.text();
    const ok = verifyStandardWebhook(
      deps.secretKey,
      {
        id: c.req.header('webhook-id'),
        timestamp: c.req.header('webhook-timestamp'),
        signature: c.req.header('webhook-signature'),
      },
      body,
      deps.nowSeconds?.(),
    );
    if (!ok) return null;
    try {
      const parsed: unknown = JSON.parse(body);
      return typeof parsed === 'object' && parsed !== null
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  app.post('/v1/hooks/auth/send-email', async (c) => {
    const payload = await verified(c);
    if (!payload || !deps) return hookError(c, 401, 'invalid signature');
    const user = payload.user as AuthHookUser | undefined;
    const data = payload.email_data as { token?: string; email_action_type?: string } | undefined;
    const message = EMAIL_MESSAGES[data?.email_action_type ?? ''];
    if (!user?.id || !data?.token || !CODE.test(data.token))
      return hookError(c, 400, 'bad payload');
    if (!message) return hookError(c, 422, 'email type not supported');

    const recipient = await deps.recipientOf(user);
    if (!recipient?.email) return hookError(c, 422, 'no recipient for this user');
    const values = { brand: recipient.brandName, code: data.token };
    await deps.messaging.email.send({
      to: recipient.email,
      fromName: recipient.brandName,
      subject: t(message.subject, values),
      text: t(message.text, values),
      tag: message.tag,
      reference: `auth-email-${c.req.header('webhook-id') ?? ''}`,
    });
    return c.json({}, 200);
  });

  app.post('/v1/hooks/auth/send-sms', async (c) => {
    const payload = await verified(c);
    if (!payload || !deps) return hookError(c, 401, 'invalid signature');
    const user = payload.user as AuthHookUser | undefined;
    const otp = (payload.sms as { otp?: string } | undefined)?.otp;
    // A phone change goes to the new number; Supabase stores numbers without the "+".
    const phone = user?.phone_change || user?.phone;
    if (!user?.id || !phone || !otp || !CODE.test(otp)) return hookError(c, 400, 'bad payload');

    const recipient = await deps.recipientOf(user);
    if (!recipient) return hookError(c, 422, 'no recipient for this user');
    await deps.messaging.sms.send(
      phone.startsWith('+') ? phone : `+${phone}`,
      t('auth.sms.code', { brand: recipient.brandName, code: otp }),
      smsSenderId(recipient.brandName),
    );
    return c.json({}, 200);
  });
}
