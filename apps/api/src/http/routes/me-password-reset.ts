// story: C2-05 · 11 §3.2 · 13 §2 · BR-AML-16 · Review Focus 5 · rules 4, 5, 11 · Forgot password for
// customers, before they can sign in. The customer website's server calls these with the hostname the
// person is on; the tenant comes from it (EC-RT-05). Every request runs as SYSTEM in that tenant.
//   POST /v1/me/password-reset           { email }   202 every time (no enumeration)
//   POST /v1/me/password-reset/code      { token }   202; a code to the account's phone (OQ-192)
//   POST /v1/me/password-reset/complete  { token, smsCode, newPassword }  204
// Without its dependencies (unit tests, contract generation) the first answers 202 and does nothing,
// the others 404.
import { AppError } from '@nexus/core';
import { withTenant, type Kysely } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  completePasswordReset,
  notifyPasswordChanged,
  refusedCodeError,
  requestPasswordReset,
  sendResetCode,
  storeNewPassword,
  type PasswordResetDeps,
} from '../../modules/identity';
import { resolveHost, tenantBrandName } from '../../modules/tenancy';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';

export interface PasswordResetRouteDeps extends PasswordResetDeps {
  /** app_user pool (DATABASE_URL). */
  db: Kysely<unknown>;
}

const hostHeader = z.object({
  'x-tenant-host': z.string().max(260).optional().openapi({
    description: 'Hostname the customer is on; the customer website passes it (default: Host).',
  }),
});
const token = z.string().min(1).max(100).openapi({ description: 'From the emailed link' });
const problems = (entries: Record<number, string>) =>
  Object.fromEntries(
    Object.entries(entries).map(([status, description]) => [
      status,
      { description, content: { 'application/problem+json': { schema: problemSchema } } },
    ]),
  );
const json = <T extends z.ZodType>(schema: T) => ({
  body: { content: { 'application/json': { schema } } },
});

const requestRoute = createRoute({
  method: 'post',
  path: '/v1/me/password-reset',
  tags: ['customer'],
  summary: 'Forgot password: email a reset link valid 30 minutes, once (C2-05)',
  request: { headers: hostHeader, ...json(z.object({ email: z.email().max(254) })) },
  responses: {
    202: { description: 'Accepted (the same answer whether or not the email has an account)' },
    ...problems({ 400: 'Invalid request' }),
  },
});

const codeRoute = createRoute({
  method: 'post',
  path: '/v1/me/password-reset/code',
  tags: ['customer'],
  summary: 'Send the reset code to the phone of the account the link belongs to (C2-05)',
  request: { headers: hostHeader, ...json(z.object({ token })) },
  responses: {
    202: { description: 'Code sent' },
    ...problems({
      400: 'Invalid request',
      403: 'No phone number: the reset cannot be finished online',
      404: 'Link expired, already used, replaced by a newer one, or unknown',
      429: 'Too many codes',
    }),
  },
});

const completeRoute = createRoute({
  method: 'post',
  path: '/v1/me/password-reset/complete',
  tags: ['customer'],
  summary: 'Set the new password; every session ends (C2-05, BR-AML-16)',
  request: {
    headers: hostHeader,
    ...json(
      z.object({
        token,
        smsCode: z.string().regex(/^\d{6}$/),
        newPassword: z.string().min(1).max(256),
      }),
    ),
  },
  responses: {
    204: { description: 'Password changed; log in again' },
    ...problems({
      400: 'Invalid request, wrong code (fields smsCode) or password refused (fields newPassword)',
      404: 'Link expired, already used, replaced by a newer one, or unknown',
      429: 'Too many wrong codes: ask for a new one',
      503: 'The new password could not be stored: ask for a new link (the old password still works)',
    }),
  },
});

export function registerPasswordResetRoutes(
  app: OpenAPIHono<AppEnv>,
  deps?: PasswordResetRouteDeps,
) {
  /** The live tenant of the host, or null (unknown host, tenant not live). */
  const tenantOf = async (host: string) => {
    if (!deps) return null;
    const tenant = await resolveHost(deps.db, host);
    return tenant && tenant.status === 'LIVE' ? tenant.tenantId : null;
  };
  const hostOf = (headerValue: string | undefined, fallback: string | undefined) =>
    headerValue ?? fallback ?? '';
  const metaOf = (ctx: AppEnv['Variables']['ctx']) => ({
    requestId: ctx.requestId,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });
  const system = (tenantId: string) => ({ tenantId, actorType: 'SYSTEM', actorId: null }) as const;

  app.openapi(requestRoute, async (c) => {
    const { email } = c.req.valid('json');
    const tenantId = await tenantOf(
      hostOf(c.req.valid('header')['x-tenant-host'], c.req.header('host')),
    );
    if (deps && tenantId) {
      await withTenant(deps.db, system(tenantId), (trx) =>
        requestPasswordReset(trx, { tenantId, email, meta: metaOf(c.get('ctx')) }, deps),
      );
    }
    return c.body(null, 202);
  });

  app.openapi(codeRoute, async (c) => {
    const tenantId = await tenantOf(
      hostOf(c.req.valid('header')['x-tenant-host'], c.req.header('host')),
    );
    if (!deps || !tenantId) throw new AppError('NOT_FOUND');
    const { token: value } = c.req.valid('json');
    await withTenant(deps.db, system(tenantId), (trx) =>
      sendResetCode(trx, { tenantId, token: value, meta: metaOf(c.get('ctx')) }, deps),
    );
    return c.body(null, 202);
  });

  app.openapi(completeRoute, async (c) => {
    const tenantId = await tenantOf(
      hostOf(c.req.valid('header')['x-tenant-host'], c.req.header('host')),
    );
    if (!deps || !tenantId) throw new AppError('NOT_FOUND');
    const body = c.req.valid('json');
    const meta = metaOf(c.get('ctx'));
    // BR-SE-02: a refused code comes back as a value, so this transaction commits the attempt (the
    // count, the lock, the audit row) before the refusal is answered.
    const done = await withTenant(deps.db, system(tenantId), (trx) =>
      completePasswordReset(trx, { tenantId, ...body, meta }, deps),
    );
    if (!done.ok) throw refusedCodeError(done);
    // OQ-193: committed first (link used, sessions ended), then the password itself.
    await storeNewPassword(deps, done, body.newPassword, { tenantId, requestId: meta.requestId });
    // BR-AML-16: tell the old channel. The password has already changed, so a failed notice is
    // logged for follow-up, never undone.
    try {
      const brand = await withTenant(deps.db, system(tenantId), (trx) =>
        tenantBrandName(trx, tenantId),
      );
      await notifyPasswordChanged(deps.otp.email, {
        to: done.email,
        brand: brand ?? '',
        resetId: done.resetId,
      });
    } catch {
      console.error(
        JSON.stringify({
          level: 'error',
          alert: 'auth.password_reset.notice_failed',
          msg: 'the password-changed email could not be sent',
          tenantId,
          resetId: done.resetId,
          requestId: meta.requestId,
        }),
      );
    }
    return c.body(null, 204);
  });
}
