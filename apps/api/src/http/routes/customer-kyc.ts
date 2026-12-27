// story: C3-01 · screens M05–M07 · 11 §3.2 (/customer/kyc) · BR-KYC-06..09 · rules 4, 9, 11, 12
// The signed-in personal customer's KYC wizard:
//   GET  /v1/customer/kyc                   status, steps and what was saved (resume, C3-01 AC1)
//   PUT  /v1/customer/kyc/steps/{step}      personal | address | purpose
//   POST /v1/customer/kyc/sdk-token         a token for the ID provider's SDK
//   POST /v1/customer/kyc/submit            the decision follows in the worker (also after a
//                                           request for a new ID check, C3-04)
//   tasks and upgrade requests               customer-kyc-tasks.ts (C3-04, C3-02)
// Customers only, in withTenant() for their own customer. The status shown never carries a provider
// label or a reason (C3-01 AC4, rule 12). Without dependencies every request is refused with 401.
import { AppError, londonDate } from '@nexus/core';
import { withTenant } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import { kycOverview, kycSdkToken, saveKycStep, submitKyc } from '../../modules/kyc';
import { corridorSourceCountries } from '../../modules/pricing';
import { enabledCorridorIds } from '../../modules/tenancy';
import { authenticate, requireCustomer, tenantContextOf } from '../auth';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';
import type { CustomerRouteDeps } from './customer-recipients';
import { kycTaskSchema, registerCustomerKycTaskRoutes } from './customer-kyc-tasks';

const KEY = z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/);
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const COUNTRY = z.string().regex(/^[A-Z]{2}$/);
const NAME = z.string().trim().min(1).max(100);

const addressSchema = z
  .object({
    line1: z.string().trim().min(1).max(200),
    line2: z.string().trim().max(200).optional(),
    city: z.string().trim().min(1).max(100),
    postcode: z.string().trim().min(1).max(20),
    country: COUNTRY,
  })
  .openapi('KycAddress');

const personalSchema = z
  .object({
    firstName: NAME,
    middleName: z.string().trim().max(100).nullable(),
    lastName: NAME,
    dob: DATE,
    nationality: z.array(COUNTRY).min(1).max(3),
    occupation: KEY,
    employmentStatus: KEY,
  })
  .openapi('KycPersonal');

const addressStepSchema = z
  .object({
    address: addressSchema,
    addressSince: DATE,
    previousAddress: addressSchema.nullable(),
  })
  .openapi('KycAddressStep');

const purposeSchema = z
  .object({ purpose: KEY, expectedMonthlyBand: KEY, sourceOfFunds: KEY })
  .openapi('KycPurpose');

const overviewSchema = z
  .object({
    status: z.enum([
      'NOT_STARTED',
      'IN_PROGRESS',
      'VERIFYING',
      'APPROVED',
      'RETRY',
      'UNDER_REVIEW',
      'REJECTED',
    ]),
    required: z.boolean(),
    canSend: z.boolean(),
    /** `kyc.address_history_years`: below this at the current address, a previous one is asked. */
    addressHistoryYears: z.number().int(),
    /** The ID check's photos are with the provider and its answer is not in yet (OQ-177). */
    awaitingProvider: z.boolean(),
    steps: z.array(
      z.object({ key: z.enum(['personal', 'address', 'purpose', 'identity']), done: z.boolean() }),
    ),
    // C3-04: what the customer is asked for (the document, never why: rule 12).
    tasks: z.array(kycTaskSchema.pick({ id: true, kind: true, docType: true })),
    saved: z.object({
      personal: personalSchema.nullable(),
      address: addressStepSchema.nullable(),
      purpose: purposeSchema.nullable(),
    }),
  })
  .openapi('CustomerKyc');

const errors = (codes: Record<number, string>) =>
  Object.fromEntries(
    Object.entries({ 401: 'Not signed in', 403: 'Not a personal customer', ...codes }).map(
      ([status, description]) => [
        status,
        { description, content: { 'application/problem+json': { schema: problemSchema } } },
      ],
    ),
  );

const getRoute = createRoute({
  method: 'get',
  path: '/v1/customer/kyc',
  tags: ['customer'],
  summary: 'The customer’s ID check: status, steps and what was saved (M05–M07)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  responses: {
    200: { description: 'KYC', content: { 'application/json': { schema: overviewSchema } } },
    ...errors({}),
  },
});

const stepRoute = (step: 'personal' | 'address' | 'purpose', schema: z.ZodType) =>
  createRoute({
    method: 'put',
    path: `/v1/customer/kyc/steps/${step}`,
    tags: ['customer'],
    summary: `Save the ${step} step of the ID check (C3-01)`,
    security: [{ bearer: [] }],
    middleware: [requireCustomer()] as const,
    request: { body: { required: true, content: { 'application/json': { schema } } } },
    responses: {
      204: { description: 'Saved' },
      ...errors({
        409: 'INVALID_STATE_TRANSITION (already submitted)',
        400: 'VALIDATION_FAILED (e.g. UNDER_18, COUNTRY_NOT_SUPPORTED, REQUIRED)',
      }),
    },
  });

const personalRoute = stepRoute('personal', personalSchema);
const addressRoute = stepRoute('address', addressStepSchema);
const purposeRoute = stepRoute('purpose', purposeSchema);

const tokenRoute = createRoute({
  method: 'post',
  path: '/v1/customer/kyc/sdk-token',
  tags: ['customer'],
  summary: 'A token for the ID provider’s SDK (document and selfie)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  responses: {
    200: {
      description: 'SDK token',
      content: {
        'application/json': {
          schema: z.object({ token: z.string(), expiresAt: z.string() }).openapi('KycSdkToken'),
        },
      },
    },
    ...errors({
      409: 'INVALID_STATE_TRANSITION',
      400: 'VALIDATION_FAILED (PERSONAL_FIRST)',
      503: 'PROVIDER_UNAVAILABLE',
    }),
  },
});

const submitRoute = createRoute({
  method: 'post',
  path: '/v1/customer/kyc/submit',
  tags: ['customer'],
  summary: 'Submit the ID check; the answer follows (Verifying…)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  responses: {
    202: { description: 'Submitted' },
    ...errors({
      409: 'INVALID_STATE_TRANSITION',
      400: 'VALIDATION_FAILED (a step is missing; step: TASKS_OPEN, IDENTITY_MISSING)',
    }),
  },
});

const refuseAll: MiddlewareHandler<AppEnv> = async () => {
  throw new AppError('UNAUTHENTICATED');
};

export function registerCustomerKycRoutes(app: OpenAPIHono<AppEnv>, deps?: CustomerRouteDeps) {
  app.use('/v1/customer/kyc', deps ? authenticate(deps.auth) : refuseAll);
  app.use('/v1/customer/kyc/*', deps ? authenticate(deps.auth) : refuseAll);

  const begin = (c: { var: AppEnv['Variables'] }) => {
    const actor = c.var.actor;
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    if (!ctx.customerId) throw new AppError('FORBIDDEN');
    const { requestId, ip, userAgent } = c.var.ctx;
    return {
      deps,
      ctx,
      customerId: ctx.customerId,
      meta: { requestId, ip, userAgent },
      today: londonDate(c.var.ctx.receivedAt),
    };
  };
  const provider = (d: CustomerRouteDeps) => {
    if (!d.kyc) throw new AppError('PROVIDER_UNAVAILABLE');
    return d.kyc;
  };

  app.openapi(getRoute, async (c) => {
    const { deps: d, ctx, customerId } = begin(c);
    const view = await withTenant(d.db, ctx, async (trx) =>
      kycOverview(trx, await d.keyring.forTenant(trx, ctx.tenantId), ctx, customerId),
    );
    const addressHistoryYears = d.settings ? await d.settings.get('kyc.address_history_years') : 3;
    return c.json({ ...view, addressHistoryYears }, 200);
  });

  const save = async (
    c: Parameters<Parameters<typeof app.openapi>[1]>[0],
    input: Parameters<typeof saveKycStep>[5],
  ) => {
    const { deps: d, ctx, customerId, meta, today } = begin(c);
    const port = provider(d);
    const years = d.settings ? await d.settings.get('kyc.address_history_years') : 3;
    await withTenant(d.db, ctx, async (trx) =>
      saveKycStep(
        trx,
        await d.keyring.forTenant(trx, ctx.tenantId),
        ctx,
        meta,
        customerId,
        input,
        {
          today,
          addressHistoryYears: years,
          sendingCountries: await corridorSourceCountries(trx, await enabledCorridorIds(trx)),
        },
        port.provider,
      ),
    );
  };

  app.openapi(personalRoute, async (c) => {
    const body = personalSchema.parse(await c.req.json());
    await save(c, { step: 'personal', data: body });
    return c.body(null, 204);
  });
  app.openapi(addressRoute, async (c) => {
    const body = addressStepSchema.parse(await c.req.json());
    await save(c, { step: 'address', data: body });
    return c.body(null, 204);
  });
  app.openapi(purposeRoute, async (c) => {
    const body = purposeSchema.parse(await c.req.json());
    await save(c, { step: 'purpose', data: body });
    return c.body(null, 204);
  });

  app.openapi(tokenRoute, async (c) => {
    const { deps: d, ctx, customerId } = begin(c);
    const token = await kycSdkToken(
      provider(d),
      (fn) => withTenant(d.db, ctx, fn),
      (trx) => d.keyring.forTenant(trx, ctx.tenantId),
      ctx,
      customerId,
    );
    return c.json({ token: token.token, expiresAt: token.expiresAt.toISOString() }, 200);
  });

  app.openapi(submitRoute, async (c) => {
    const { deps: d, ctx, customerId, meta } = begin(c);
    await withTenant(d.db, ctx, async (trx) =>
      submitKyc(trx, await d.keyring.forTenant(trx, ctx.tenantId), ctx, meta, customerId),
    );
    return c.body(null, 202);
  });

  registerCustomerKycTaskRoutes(app, deps);
}
