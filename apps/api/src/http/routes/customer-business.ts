// story: C4-01, C4-02, C4-10, C4-13 · screens B01, B04 · 11 §3 (KYB, /me/business/{id}) · BR-KYB-06..08
// · rules 4, 9, 11, 12 · A customer opens a business account: find the company in the registry, start
// the application, answer the B01 questions, read the application. Customers only; everything runs
// in withTenant() for the caller's tenant, and per business only through the caller's own link to it
// (actingFor). Raw application states never leave the API (rule 12): customerStatus only.
import { AppError, customerKybView, isKybApplicationStatus } from '@nexus/core';
import { withTenant } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  BUSINESS_PURPOSES,
  MONTHLY_VOLUME_BANDS,
  actingFor,
  getApplication,
  myBusinesses,
  searchRegistry,
  startApplication,
  updateAnswers,
} from '../../modules/customers';
import { authenticate, requireCustomer, tenantContextOf } from '../auth';
import type { AppEnv } from '../context';
import type { MiddlewareHandler } from 'hono';
import { problemSchema } from '../problem';
import type { CustomerRouteDeps } from './customer-recipients';

const problems = (codes: Record<number, string>) =>
  Object.fromEntries(
    Object.entries(codes).map(([status, description]) => [
      status,
      { description, content: { 'application/problem+json': { schema: problemSchema } } },
    ]),
  );

const kybStatusSchema = z
  .object({
    label: z.enum([
      'draft',
      'checking',
      'waitingForPeople',
      'inReview',
      'actionNeeded',
      'approved',
      'notApproved',
    ]),
    tone: z.enum(['success', 'info', 'warning', 'neutral']),
    editable: z.boolean(),
  })
  .openapi('CustomerKybStatus', {
    description: 'The application as the business sees it (rule 12): never a reason.',
  });

const businessId = z.object({ businessId: z.uuid() });

const myBusinessesRoute = createRoute({
  method: 'get',
  path: '/v1/customer/businesses',
  tags: ['customer'],
  summary: 'Businesses the signed-in person acts for (website sidebar, B04)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  responses: {
    200: {
      description: 'By name',
      content: {
        'application/json': {
          schema: z.object({
            data: z.array(
              z.object({
                businessId: z.uuid(),
                legalName: z.string(),
                bizRole: z.string().nullable(),
                applicationStatus: kybStatusSchema.nullable(),
              }),
            ),
          }),
        },
      },
    },
    ...problems({ 401: 'Not signed in', 403: 'Not a customer' }),
  },
});

const hitSchema = z
  .object({
    registrationNumber: z.string(),
    legalName: z.string(),
    companyStatus: z.string(),
    incorporatedOn: z.string(),
  })
  .openapi('RegistrySearchHit');

const searchRoute = createRoute({
  method: 'post',
  path: '/v1/customer/business/registry-search',
  tags: ['customer'],
  summary: 'Find a company in the registry by name or number (B01, C4-01)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  request: {
    body: {
      content: {
        'application/json': {
          schema: z.object({ country: z.enum(['GB']), query: z.string().trim().min(2).max(160) }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'At most 10 companies',
      content: { 'application/json': { schema: z.object({ data: z.array(hitSchema) }) } },
    },
    ...problems({
      400: 'Invalid request',
      401: 'Not signed in',
      403: 'Not a customer',
      503: 'PROVIDER_UNAVAILABLE',
    }),
  },
});

const startRoute = createRoute({
  method: 'post',
  path: '/v1/customer/business',
  tags: ['customer'],
  summary: 'Start a business account application for a registered company (B01, C4-10)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  request: {
    body: {
      content: {
        'application/json': {
          schema: z.object({
            country: z.enum(['GB']),
            registrationNumber: z.string().regex(/^[A-Z0-9]{6,10}$/i),
            applicantOfficerRef: z.string().min(1).max(100).nullable().openapi({
              description:
                'The registry officer the applicant is; null for an authorised person, who uploads a letter of authority (BR-KYB-07).',
            }),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: 'The business (REGISTERED) and its draft application',
      content: {
        'application/json': {
          schema: z.object({ businessId: z.uuid(), applicationId: z.uuid() }),
        },
      },
    },
    ...problems({
      400: 'Invalid request (applicantOfficerRef is not a director: NOT_A_DIRECTOR)',
      401: 'Not signed in',
      403: 'Not a customer',
      404: 'No such company',
      409: 'BUSINESS_ALREADY_REGISTERED',
      422: 'BUSINESS_NOT_ELIGIBLE (fields: COMPANY_TYPE_NOT_SUPPORTED, COMPANY_NOT_ACTIVE)',
      503: 'PROVIDER_UNAVAILABLE',
    }),
  },
});

const personSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    isDirector: z.boolean(),
    ownershipPct: z.string().nullable(),
    isApplicant: z.boolean(),
    fromRegistry: z.boolean(),
    mustVerify: z.boolean(),
    verification: z.enum(['NOT_STARTED', 'INVITED', 'IN_PROGRESS', 'VERIFIED', 'FAILED']),
  })
  .openapi('BusinessPerson');

const applicationSchema = z
  .object({
    businessId: z.uuid(),
    applicationId: z.uuid(),
    customerRef: z.string(),
    version: z.number().int(),
    customerStatus: kybStatusSchema,
    company: z.object({
      legalName: z.string(),
      registrationNumber: z.string().nullable(),
      companyType: z.string().nullable(),
      incorporatedOn: z.string().nullable(),
      registeredAddress: z.unknown(),
      sicCodes: z.array(z.string()),
    }),
    answers: z.object({
      tradingName: z.string().nullable(),
      website: z.string().nullable(),
      monthlyVolumeBand: z.string().nullable(),
      purpose: z.string().nullable(),
    }),
    applicantIsDirector: z.boolean(),
    people: z.array(personSchema),
    peopleProgress: z.object({ required: z.number().int(), verified: z.number().int() }),
    submittedAt: z.string().nullable(),
    decisionDueAt: z.string().nullable(),
  })
  .openapi('BusinessApplication');

const getRoute = createRoute({
  method: 'get',
  path: '/v1/me/business/{businessId}/application',
  tags: ['customer'],
  summary: 'The business’s KYB application (B01–B04)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  request: { params: businessId },
  responses: {
    200: {
      description: 'Company (registry, read-only), answers, people and status',
      content: { 'application/json': { schema: applicationSchema } },
    },
    ...problems({
      401: 'Not signed in',
      403: 'Not a customer, or a role that cannot see the application',
      404: 'No such business for this person',
    }),
  },
});

const detailsRoute = createRoute({
  method: 'put',
  path: '/v1/me/business/{businessId}/details',
  tags: ['customer'],
  summary: 'The business’s answers on B01 (C4-02)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  request: {
    params: businessId,
    body: {
      content: {
        'application/json': {
          schema: z.object({
            tradingName: z.string().trim().min(1).max(200).nullable(),
            website: z.string().trim().min(3).max(200).nullable(),
            monthlyVolumeBand: z.enum(MONTHLY_VOLUME_BANDS),
            purpose: z.enum(BUSINESS_PURPOSES),
          }),
        },
      },
    },
  },
  responses: {
    204: { description: 'Saved' },
    ...problems({
      400: 'Invalid request',
      401: 'Not signed in',
      403: 'Only the owner or an admin answers',
      404: 'No such business for this person',
      409: 'INVALID_STATE_TRANSITION: the application can no longer be changed',
    }),
  },
});

const refuseAll: MiddlewareHandler<AppEnv> = async () => {
  throw new AppError('UNAUTHENTICATED');
};

export function registerCustomerBusinessRoutes(app: OpenAPIHono<AppEnv>, deps?: CustomerRouteDeps) {
  const guard = deps ? authenticate(deps.auth) : refuseAll;
  app.use('/v1/customer/businesses', guard);
  app.use('/v1/customer/business', guard);
  app.use('/v1/customer/business/*', guard);
  app.use('/v1/me/business/*', guard);

  const ready = (c: { get: (k: 'actor') => AppEnv['Variables']['actor'] }) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    return { deps, personal: tenantContextOf(actor) };
  };
  const registry = () => {
    if (!deps?.registry) throw new AppError('PROVIDER_UNAVAILABLE');
    return deps.registry;
  };

  app.openapi(myBusinessesRoute, async (c) => {
    const { deps, personal } = ready(c);
    const rows = await myBusinesses(deps.db, personal);
    const data = rows.map((r) => ({
      businessId: r.businessId,
      legalName: r.legalName,
      bizRole: r.bizRole,
      applicationStatus:
        r.applicationStatus && isKybApplicationStatus(r.applicationStatus)
          ? customerKybView(r.applicationStatus)
          : null,
    }));
    return c.json({ data }, 200);
  });

  app.openapi(searchRoute, async (c) => {
    ready(c);
    const { country, query } = c.req.valid('json');
    return c.json({ data: await searchRegistry(registry(), country, query) }, 200);
  });

  app.openapi(startRoute, async (c) => {
    const { deps, personal } = ready(c);
    const { requestId, ip, userAgent } = c.get('ctx');
    const started = await startApplication(
      registry(),
      personal,
      { requestId, ip, userAgent },
      c.req.valid('json'),
      (ctx, fn) =>
        withTenant(deps.db, ctx, async (trx) =>
          fn(trx, await deps.keyring.forTenant(trx, ctx.tenantId)),
        ),
    );
    return c.json(started, 201);
  });

  app.openapi(getRoute, async (c) => {
    const { deps, personal } = ready(c);
    const { businessId: id } = c.req.valid('param');
    const ctx = await actingFor(deps.db, personal, id, [
      'OWNER',
      'ADMIN',
      'MAKER',
      'APPROVER',
      'VIEWER',
    ]);
    const view = await withTenant(deps.db, ctx, async (trx) =>
      getApplication(trx, await deps.keyring.forTenant(trx, ctx.tenantId), id),
    );
    return c.json(view, 200);
  });

  app.openapi(detailsRoute, async (c) => {
    const { deps, personal } = ready(c);
    const { businessId: id } = c.req.valid('param');
    const ctx = await actingFor(deps.db, personal, id, ['OWNER', 'ADMIN']);
    const { requestId, ip, userAgent } = c.get('ctx');
    await withTenant(deps.db, ctx, (trx) =>
      updateAnswers(trx, ctx, { requestId, ip, userAgent }, id, c.req.valid('json')),
    );
    return c.body(null, 204);
  });
}
