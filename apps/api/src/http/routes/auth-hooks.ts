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
import { logUnexpected } from '../problem';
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
    const { rows } = await sql<{ account_id: string; tenant_id: string | null; status: string }>`
      select account_id, tenant_id, status from identity.resolve_actor(${user.id}::uuid)`.execute(
      db,
    );
    const account = rows[0];
    // Codes only for active accounts: a deactivated (P1-05) or not yet active account gets nothing.
    if (account?.status !== 'ACTIVE') return null;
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

/**
 * Supabase email_action_type -> our message. Only what a story offers; every other type is refused,
 * so Supabase sends nothing. In particular sign-in by email code (magiclink, email) is refused: it
 * would skip the password and the API's sign-in (C2-03). The sign-up confirmation comes with C2-01,
 * whose flow creates the account before any code is sent; email_change with its own story.
 */
const EMAIL_MESSAGES: Record<string, { subject: MessageKey; text: MessageKey; tag: string }> = {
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
};

const CODE = /^\d{6}$/;

/** Supabase hook error format: the status and message are shown to Supabase, never to a customer. */
function hookError(c: Context<AppEnv>, status: 400 | 401 | 422 | 500, message: string) {
  return c.json({ error: { http_code: status, message } }, status);
}

/** A delivery failure answers in the hook format (Supabase shows it), logged without content. */
async function deliver(c: Context<AppEnv>, send: () => Promise<unknown>) {
  try {
    await send();
    return c.json({}, 200);
  } catch (error) {
    logUnexpected(c.get('ctx').requestId, error);
    return hookError(c, 500, 'delivery failed');
  }
}

type Verified = { ok: true; payload: Record<string, unknown> } | { ok: false; status: 400 | 401 };

export function registerAuthHookRoutes(app: Hono<AppEnv>, deps?: AuthHookDeps) {
  async function verified(c: Context<AppEnv>): Promise<Verified> {
    if (!deps) return { ok: false, status: 401 };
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
    if (!ok) return { ok: false, status: 401 };
    try {
      const parsed: unknown = JSON.parse(body);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? { ok: true, payload: parsed as Record<string, unknown> }
        : { ok: false, status: 400 };
    } catch {
      return { ok: false, status: 400 };
    }
  }
  const refuse = (c: Context<AppEnv>, v: Extract<Verified, { ok: false }>) =>
    hookError(c, v.status, v.status === 401 ? 'invalid signature' : 'bad payload');

  app.post('/v1/hooks/auth/send-email', async (c) => {
    const v = await verified(c);
    if (!v.ok || !deps) return refuse(c, v.ok ? { ok: false, status: 401 } : v);
    const { payload } = v;
    const user = payload.user as AuthHookUser | undefined;
    const data = payload.email_data as { token?: string; email_action_type?: string } | undefined;
    const message = EMAIL_MESSAGES[data?.email_action_type ?? ''];
    if (!user?.id || !data?.token || !CODE.test(data.token))
      return hookError(c, 400, 'bad payload');
    if (!message) return hookError(c, 422, 'email type not supported');

    const recipient = await deps.recipientOf(user);
    if (!recipient?.email) return hookError(c, 422, 'no recipient for this user');
    const values = { brand: recipient.brandName, code: data.token };
    return deliver(c, () =>
      deps.messaging.email.send({
        to: recipient.email as string,
        fromName: recipient.brandName,
        subject: t(message.subject, values),
        text: t(message.text, values),
        tag: message.tag,
        reference: `auth-email-${c.req.header('webhook-id') ?? ''}`,
      }),
    );
  });

  // Ready for the phone check of C2-01; Supabase's phone provider stays off until then (config.toml),
  // so no sign-in by SMS code exists.
  app.post('/v1/hooks/auth/send-sms', async (c) => {
    const v = await verified(c);
    if (!v.ok || !deps) return refuse(c, v.ok ? { ok: false, status: 401 } : v);
    const { payload } = v;
    const user = payload.user as AuthHookUser | undefined;
    const otp = (payload.sms as { otp?: string } | undefined)?.otp;
    // A phone change goes to the new number; Supabase stores numbers without the "+".
    const phone = user?.phone_change || user?.phone;
    if (!user?.id || !phone || !otp || !CODE.test(otp)) return hookError(c, 400, 'bad payload');

    const recipient = await deps.recipientOf(user);
    if (!recipient) return hookError(c, 422, 'no recipient for this user');
    return deliver(c, () =>
      deps.messaging.sms.send({
        to: phone.startsWith('+') ? phone : `+${phone}`,
        text: t('auth.sms.code', { brand: recipient.brandName, code: otp }),
        senderId: smsSenderId(recipient.brandName),
        reference: `auth-sms-${c.req.header('webhook-id') ?? ''}`,
      }),
    );
  });
}
