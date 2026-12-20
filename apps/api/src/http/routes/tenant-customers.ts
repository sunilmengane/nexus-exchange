// story: T2-01 · screen T03 · 11 §3.3 (GET /v1/tenant/customers) · 02 §4.2 · rules 4, 11, 12
// The tenant console's customer list. Signed-in tenant staff with tenant.customer.read only; every
// query runs in withTenant() for the caller's own tenant (from their account, never the URL).
// Without auth configuration (unit tests, contract generation) every request is refused with 401.
import { AppError } from '@nexus/core';
import { withTenant, type Kysely } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import type { Money } from '@nexus/core';
import {
  CUSTOMER_FILTERS,
  countCustomers,
  getCustomerDetail,
  listCustomers,
} from '../../modules/customers';
import type { StepUpService } from '../../modules/identity';
import type { IdempotencyStore } from '../../modules/jobs';
import type { ApprovalService, SettingsService } from '../../modules/platform-settings';
import type { TenantKeyring } from '../../security';
import { authenticate, requirePermission, tenantContextOf, type AuthDeps } from '../auth';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';

export interface TenantRouteDeps {
  auth: AuthDeps;
  /** app_user pool (DATABASE_URL). */
  db: Kysely<unknown>;
  keyring: TenantKeyring;
  /** Platform settings (tier limits on the Customer 360, T2-02). Without them no limits show. */
  settings?: Pick<SettingsService, 'get'>;
  /** Idempotency-Key records (rule 5); without them POST /v1/tenant/transfers/{id}/release answers 401. */
  idempotency?: IdempotencyStore;
  /** Step-up (P1-03, OQ-80): releasing a hold needs a token; without the service it answers 503. */
  stepUp?: StepUpService;
  /** Two-person approvals (BR-RF-08): a refund above the threshold files its request through it. */
  approvals?: ApprovalService;
}

const moneySchema = z.object({
  amountMinor: z.string().regex(/^-?\d+$/),
  currency: z.string().length(3),
});

const customerSchema = z
  .object({
    id: z.uuid(),
    ref: z.string(),
    name: z.string(),
    emailMasked: z.string().nullable().openapi({ example: 't•••@mail.co.uk' }),
    type: z.enum(['INDIVIDUAL', 'BUSINESS']),
    tier: z.string().nullable(),
    staffStatus: z.object({
      label: z.string(),
      tone: z.enum(['success', 'info', 'danger', 'warning', 'neutral']),
      group: z.enum(['ACTIVE', 'NEEDS_REVIEW', 'ONBOARDING', 'RESTRICTED', 'CLOSED']),
    }),
    riskBand: z.enum(['LOW', 'MEDIUM', 'HIGH']).nullable(),
    sentLifetime: moneySchema,
    joinedAt: z.iso.datetime(),
  })
  .openapi('TenantCustomer');

const customerDetailSchema = customerSchema
  .extend({
    stats: z.object({
      transferCount: z.number().int().nonnegative(),
      averageTransfer: moneySchema.nullable(),
      lastActiveAt: z.iso.datetime().nullable(),
      openTickets: z.number().int().nonnegative(),
    }),
    personal: z
      .object({
        phoneMasked: z.string().nullable().openapi({ example: '+44 ••••• •0123' }),
        dateOfBirthMasked: z.string().nullable().openapi({ example: '••/••/1988' }),
        addressMasked: z.string().nullable().openapi({ example: '•• London' }),
        nationalities: z.array(z.string().length(2)),
        occupation: z.string().nullable(),
      })
      .nullable()
      .openapi({ description: 'Masked (rule 11). Null for business customers (T2-06).' }),
    limits: z.object({
      reviewedAt: z.iso.datetime().nullable(),
      windows: z.array(
        z.object({
          window: z.enum(['ROLLING_30_DAYS', 'ROLLING_365_DAYS']),
          used: moneySchema,
          limit: moneySchema.nullable().openapi({ description: 'Null: set per approval.' }),
        }),
      ),
    }),
    devices: z
      .array(
        z.object({
          id: z.uuid(),
          kind: z.enum(['APP', 'WEB']),
          name: z.string(),
          appVersion: z.string().nullable(),
          trusted: z.boolean(),
          lastSeenAt: z.iso.datetime(),
          city: z.string().nullable(),
        }),
      )
      .openapi({ description: 'Empty until device tracking exists.' }),
    recipients: z
      .array(
        z.object({
          name: z.string(),
          country: z.string().length(2),
          bankName: z.string(),
          accountMasked: z.string(),
          nameCheck: z.enum(['MATCHED', 'NOT_CHECKED']),
          transferCount: z.number().int().positive(),
          lastPayoutFailedAt: z.iso.datetime().nullable(),
        }),
      )
      .openapi({ description: 'Empty until recipients exist (C6).' }),
  })
  .openapi('TenantCustomerDetail');

const searchQuery = z.string().trim().max(60).default('').openapi({
  description:
    'Reference prefix, exact full name or exact email (names are encrypted: no partial match).',
});

const errors = {
  400: {
    description: 'Invalid query',
    content: { 'application/problem+json': { schema: problemSchema } },
  },
  401: {
    description: 'Not signed in',
    content: { 'application/problem+json': { schema: problemSchema } },
  },
  403: {
    description: 'Not allowed',
    content: { 'application/problem+json': { schema: problemSchema } },
  },
} as const;

const canRead = requirePermission('tenant.customer.read');

const listRoute = createRoute({
  method: 'get',
  path: '/v1/tenant/customers',
  tags: ['tenant'],
  summary: 'Customers of the signed-in staff member’s tenant (T03)',
  security: [{ bearer: [] }],
  middleware: [canRead] as const,
  request: {
    query: z.object({
      filter: z.enum(CUSTOMER_FILTERS).default('ALL'),
      q: searchQuery,
      cursor: z.uuid().optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50),
    }),
  },
  responses: {
    200: {
      description: 'A page of customers',
      content: {
        'application/json': {
          schema: z.object({ data: z.array(customerSchema), nextCursor: z.uuid().nullable() }),
        },
      },
    },
    ...errors,
  },
});

const countsRoute = createRoute({
  method: 'get',
  path: '/v1/tenant/customers/counts',
  tags: ['tenant'],
  summary: 'How many customers each T03 filter shows',
  security: [{ bearer: [] }],
  middleware: [canRead] as const,
  request: { query: z.object({ q: searchQuery }) },
  responses: {
    200: {
      description: 'Counts per filter',
      content: {
        'application/json': {
          schema: z.object(Object.fromEntries(CUSTOMER_FILTERS.map((f) => [f, z.number().int()]))),
        },
      },
    },
    ...errors,
  },
});

const detailRoute = createRoute({
  method: 'get',
  path: '/v1/tenant/customers/{id}',
  tags: ['tenant'],
  summary: 'One customer of the signed-in staff member’s tenant, masked (T04 Customer 360)',
  security: [{ bearer: [] }],
  middleware: [canRead] as const,
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: {
      description: 'The customer',
      content: { 'application/json': { schema: customerDetailSchema } },
    },
    ...errors,
    404: {
      description: 'Unknown customer, or another tenant’s (never 403: existence does not leak)',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
  },
});

/** 06 §6.1 · 25 §2.5–2.6: the monthly send limit of a KYC tier, from platform settings (rule 10). */
async function tierMonthlyLimit(
  settings: TenantRouteDeps['settings'],
  tier: string | null,
): Promise<Money | null | undefined> {
  if (!settings) return undefined;
  switch (tier) {
    case 'T1':
      return settings.get('kyc.tier1');
    case 'T2':
      return settings.get('kyc.tier2');
    case 'BUSINESS':
      return settings.get('limits.biz_monthly');
    case 'T3':
      return null; // Set per approval (06 §6.1).
    default:
      return undefined; // T0 or not yet verified: cannot send.
  }
}

const refuseAll: MiddlewareHandler<AppEnv> = async () => {
  throw new AppError('UNAUTHENTICATED');
};

export function registerTenantCustomerRoutes(app: OpenAPIHono<AppEnv>, deps?: TenantRouteDeps) {
  app.use('/v1/tenant/*', deps ? authenticate(deps.auth) : refuseAll);

  app.openapi(listRoute, async (c) => {
    if (!deps) throw new AppError('UNAUTHENTICATED');
    const actor = c.get('actor');
    if (!actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { filter, q, cursor, limit } = c.req.valid('query');
    const page = await withTenant(deps.db, ctx, async (trx) =>
      listCustomers(trx, await deps.keyring.forTenant(trx, ctx.tenantId), {
        filter,
        q,
        cursor: cursor ?? null,
        limit,
      }),
    );
    return c.json(page, 200);
  });

  app.openapi(countsRoute, async (c) => {
    if (!deps) throw new AppError('UNAUTHENTICATED');
    const actor = c.get('actor');
    if (!actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { q } = c.req.valid('query');
    const counts = await withTenant(deps.db, ctx, async (trx) =>
      countCustomers(trx, await deps.keyring.forTenant(trx, ctx.tenantId), q),
    );
    return c.json(counts, 200);
  });

  // After /counts, so that path never reads as an id.
  app.openapi(detailRoute, async (c) => {
    if (!deps) throw new AppError('UNAUTHENTICATED');
    const actor = c.get('actor');
    if (!actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { id } = c.req.valid('param');
    const customer = await withTenant(deps.db, ctx, async (trx) =>
      getCustomerDetail(trx, await deps.keyring.forTenant(trx, ctx.tenantId), id, (tier) =>
        tierMonthlyLimit(deps.settings, tier),
      ),
    );
    if (!customer) throw new AppError('NOT_FOUND');
    return c.json(customer, 200);
  });
}
