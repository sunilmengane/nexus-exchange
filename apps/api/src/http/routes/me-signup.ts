// story: C2-01, C2-02 (type choice) · 11 §3.2 (POST /v1/me/signup, /v1/me/verify-otp) · 04a C2-01
// AC1–AC3 · BR-SE-02 · rules 4, 11 · Customer sign-up through the API. The customer website's server
// calls these with the hostname the person is on (x-tenant-host, as /v1/me/login). The sign-up always
// answers 202 { signupId } once the form is valid, whether or not the email already has an account
// (AC3); the codes arrive by email and SMS. Two verified codes activate the account (OQ-105); the
// person then signs in and sets up the authenticator (C2-03 pages).
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { AppError } from '@nexus/core';
import { registerCustomer } from '../../modules/customers';
import {
  resendSignupCode,
  signup,
  verifySignupCode,
  type SignupDeps,
  type SignupHooks,
} from '../../modules/identity';
import { corridorSourceCountries } from '../../modules/pricing';
import { enabledCorridorIds } from '../../modules/tenancy';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';

export type SignupRouteDeps = SignupDeps;

const hooks: SignupHooks = {
  sendingCountries: async (trx) => corridorSourceCountries(trx, await enabledCorridorIds(trx)),
  registerCustomer: (trx, ctx, meta, input) => registerCustomer(trx, ctx, meta, input),
};

const hostHeader = z.object({
  'x-tenant-host': z.string().max(260).optional().openapi({
    description: 'Hostname the customer is on; the customer website passes it (default: Host).',
  }),
});
const problem = (description: string) => ({
  description,
  content: { 'application/problem+json': { schema: problemSchema } },
});
const channel = z.enum(['EMAIL', 'SMS']);
const signupId = z.uuid().openapi({ description: 'From POST /v1/me/signup.' });
const progress = z
  .object({ emailVerified: z.boolean(), phoneVerified: z.boolean() })
  .openapi('SignupProgress');

const signupRoute = createRoute({
  method: 'post',
  path: '/v1/me/signup',
  tags: ['customer'],
  summary: 'Customer sign-up on the tenant of the given hostname; sends an email and an SMS code',
  request: {
    headers: hostHeader,
    body: {
      content: {
        'application/json': {
          schema: z
            .object({
              type: z.enum(['INDIVIDUAL', 'BUSINESS']),
              email: z.email().max(254),
              phone: z
                .string()
                .min(1)
                .max(40)
                .openapi({ description: 'As typed; E.164 is stored.' }),
              password: z.string().min(1).max(256),
              residenceCountry: z.string().regex(/^[A-Z]{2}$/),
              acceptedLegalIds: z.array(z.uuid()).min(1).max(5).openapi({
                description: 'The ids of the terms and privacy notice in force, both required.',
              }),
              marketingConsent: z.boolean().default(false),
            })
            .openapi('SignupRequest'),
        },
      },
    },
  },
  responses: {
    202: {
      description: 'Accepted; the same answer whether or not the email already has an account',
      content: {
        'application/json': {
          schema: z.object({ signupId }).openapi('SignupAccepted'),
        },
      },
    },
    400: problem('Invalid form (field codes only)'),
    404: problem('Unknown or not live hostname'),
    429: problem('Too many sign-up attempts'),
    503: problem('Codes could not be sent'),
  },
});

const verifyRoute = createRoute({
  method: 'post',
  path: '/v1/me/verify-otp',
  tags: ['customer'],
  summary: 'Checks a sign-up code (email or SMS); both verified activate the account',
  request: {
    headers: hostHeader,
    body: {
      content: {
        'application/json': {
          schema: z.object({
            signupId: z.string().max(64),
            channel,
            code: z.string().max(12),
          }),
        },
      },
    },
  },
  responses: {
    200: { description: 'Verified', content: { 'application/json': { schema: progress } } },
    400: problem('Invalid request'),
    404: problem('Unknown or not live hostname'),
    409: problem(
      'INVALID_STATE_TRANSITION: another sign-up for this email is finishing; the same code can be sent again',
    ),
    422: problem('CODE_INVALID (also for an unknown sign-up), CODE_EXPIRED or CODE_LOCKED'),
    503: problem(
      'PROVIDER_UNAVAILABLE: the login could not be finished; the same code can be sent again',
    ),
  },
});

const resendRoute = createRoute({
  method: 'post',
  path: '/v1/me/otp/resend',
  tags: ['customer'],
  summary: 'Sends a new sign-up code (after 60 s, at most 5 an hour)',
  request: {
    headers: hostHeader,
    body: {
      content: {
        'application/json': {
          schema: z.object({ signupId: z.string().max(64), channel }),
        },
      },
    },
  },
  responses: {
    202: { description: 'Sent, or nothing to send (same answer)' },
    400: problem('Invalid request'),
    404: problem('Unknown or not live hostname'),
    429: problem('Too soon, or too many codes this hour'),
  },
});

export function registerSignupRoutes(app: OpenAPIHono<AppEnv>, deps?: SignupRouteDeps) {
  const need = () => {
    if (!deps) throw new AppError('PROVIDER_UNAVAILABLE');
    return deps;
  };
  const hostOf = (header: string | undefined, fallback: string | undefined) =>
    header ?? fallback ?? '';

  app.openapi(signupRoute, async (c) => {
    const d = need();
    const body = c.req.valid('json');
    const meta = c.get('ctx');
    const result = await signup(
      d,
      hooks,
      body,
      hostOf(c.req.valid('header')['x-tenant-host'], c.req.header('host')),
      { requestId: meta.requestId, ip: meta.ip, userAgent: meta.userAgent },
    );
    return c.json(result, 202);
  });

  app.openapi(verifyRoute, async (c) => {
    const d = need();
    const meta = c.get('ctx');
    const result = await verifySignupCode(
      d,
      hooks,
      c.req.valid('json'),
      hostOf(c.req.valid('header')['x-tenant-host'], c.req.header('host')),
      { requestId: meta.requestId, ip: meta.ip, userAgent: meta.userAgent },
    );
    return c.json(result, 200);
  });

  app.openapi(resendRoute, async (c) => {
    const d = need();
    const meta = c.get('ctx');
    await resendSignupCode(
      d,
      c.req.valid('json'),
      hostOf(c.req.valid('header')['x-tenant-host'], c.req.header('host')),
      { requestId: meta.requestId, ip: meta.ip, userAgent: meta.userAgent },
    );
    return c.body(null, 202);
  });
}
