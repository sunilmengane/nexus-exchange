// story: C6-01, C6-02 · screens W03, M10, M18 · 11 §3 (/v1/customer/recipients, banks) · rules 4, 5, 9, 11, 12
// The signed-in customer's own recipients. Customers only (requireCustomer); every query runs in
// withTenant() for their tenant and customer (from their account, never the request), so RLS shows
// them their own recipients and nobody else's. Without auth configuration (unit tests, contract
// generation) every request is refused with 401.
import { AppError, customerRecipientView } from '@nexus/core';
import { withTenant, type Kysely } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import { assertActiveCustomer, type InviteDeps } from '../../modules/customers';
import type {
  CompanyRegistryPort,
  DocumentPorts,
  KycPort,
  NameEnquiryPort,
} from '../../modules/integrations';
import type { SettingsService } from '../../modules/platform-settings';
import type { IdempotencyStore } from '../../modules/jobs';
import {
  RECIPIENT_FIELD,
  RELATIONSHIPS,
  addRecipient,
  checkAccount,
  listBanks,
  listRecipients,
} from '../../modules/recipients';
import type { StepUpService } from '../../modules/identity';
import type { TenantKeyring } from '../../security';
import { authenticate, requireCustomer, tenantContextOf, type AuthDeps } from '../auth';
import type { AppEnv } from '../context';
import { idempotency } from '../idempotency';
import { problemSchema } from '../problem';
import { searchHash } from '../../security';
import { requireStepUp } from '../step-up';
import { STEP_UP_HEADER_SCHEMA } from '../step-up-schema';

export interface CustomerRouteDeps {
  auth: AuthDeps;
  /** app_user pool (DATABASE_URL). */
  db: Kysely<unknown>;
  keyring: TenantKeyring;
  /** C6-02: the bank account name check (mock until the payout provider adapters land). Without it
   *  adding a recipient answers 503 PROVIDER_UNAVAILABLE. */
  nameEnquiry?: NameEnquiryPort;
  /** C4-01: the company registry (mock until P9-03); without it the business routes answer 503. */
  registry?: CompanyRegistryPort;
  /** C4-12: object storage and malware scan (mocks until P10-01-T2 / P10-02); else 503. */
  documents?: DocumentPorts;
  /** C4-11: email port and website URL for each person's own ID link; else invites answer 503. */
  invites?: InviteDeps;
  /** Platform settings (kyc.kyb_decision_days); the spec default 2 without them. */
  settings?: Pick<SettingsService, 'get'>;
  /** Idempotency-Key records (rule 5); without it POST /v1/customer/recipients answers 503. */
  idempotency?: IdempotencyStore;
  /** Step-up (P1-03): adding a recipient needs a token; without the service it answers 503. */
  stepUp?: StepUpService;
  /** C3-01: the ID provider (mock until P9-02); without it the KYC wizard answers 503. */
  kyc?: KycPort;
}

const recipientSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    country: z.string().length(2),
    currency: z.string().length(3),
    bankName: z.string().nullable(),
    accountLast4: z
      .string()
      .regex(/^\d{4}$/)
      .nullable()
      .openapi({ description: 'The only part of the account number that leaves the API.' }),
    relationship: z.enum(RELATIONSHIPS),
    isFavourite: z.boolean(),
    customerStatus: z
      .object({
        label: z.string(),
        tone: z.enum(['success', 'info', 'danger', 'warning', 'neutral']),
        canSend: z.boolean(),
      })
      .openapi({
        description: 'Customer view of the state (rule 12); raw states stay server-side.',
      }),
  })
  .openapi('CustomerRecipient');

const listRoute = createRoute({
  method: 'get',
  path: '/v1/customer/recipients',
  tags: ['customer'],
  summary: 'The signed-in customer’s saved recipients (W03, M09)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  responses: {
    200: {
      description: 'Favourites first, then newest first; deleted recipients are left out',
      content: { 'application/json': { schema: z.object({ data: z.array(recipientSchema) }) } },
    },
    401: {
      description: 'Not signed in',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
    403: {
      description: 'Not a customer',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
  },
});

const bankSchema = z.object({ code: z.string(), name: z.string() }).openapi('Bank');
const nuban = z
  .string()
  .regex(/^\d{10}$/)
  .openapi({ description: '10-digit NUBAN (BR-RC-02)' });
const bankCode = z.string().regex(/^\d{3,6}$/);
const personName = z.string().trim().min(1).max(60);

const problems = (codes: Record<number, string>) =>
  Object.fromEntries(
    Object.entries(codes).map(([status, description]) => [
      status,
      { description, content: { 'application/problem+json': { schema: problemSchema } } },
    ]),
  );

const banksRoute = createRoute({
  method: 'get',
  path: '/v1/customer/banks',
  tags: ['customer'],
  summary: 'Banks a recipient can have in a country (M10 bank picker)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  request: { query: z.object({ country: z.enum(['NG']) }) },
  responses: {
    200: {
      description: 'Enabled banks, by name',
      content: { 'application/json': { schema: z.object({ data: z.array(bankSchema) }) } },
    },
    ...problems({ 400: 'Invalid query', 401: 'Not signed in', 403: 'Not a customer' }),
  },
});

const nameEnquiryRoute = createRoute({
  method: 'post',
  path: '/v1/customer/recipients/name-enquiry',
  tags: ['customer'],
  summary: 'Who holds this account? (NIP name enquiry, BR-RC-03, M10)',
  security: [{ bearer: [] }],
  middleware: [requireCustomer()] as const,
  request: {
    body: {
      content: {
        'application/json': {
          schema: z.object({ country: z.enum(['NG']), bankCode, accountNumber: nuban }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'FOUND with the bank’s name, or UNAVAILABLE (can still be saved, unverified)',
      content: {
        'application/json': {
          schema: z.object({
            status: z.enum(['FOUND', 'UNAVAILABLE']),
            accountName: z.string().nullable(),
          }),
        },
      },
    },
    ...problems({
      400: 'Invalid request',
      401: 'Not signed in',
      403: 'Not a customer, CUSTOMER_NOT_ACTIVE or CUSTOMER_FROZEN',
      422: 'INVALID_ACCOUNT_NUMBER: check digit fails or no such account',
      503: 'PROVIDER_UNAVAILABLE',
    }),
  },
});

const addBody = z.object({
  country: z.enum(['NG']),
  bankCode,
  accountNumber: nuban,
  firstName: personName,
  lastName: personName,
  relationship: z.enum(RELATIONSHIPS),
  confirmPartialMatch: z.boolean().default(false).openapi({
    description: 'BR-RC-03: the customer saw the bank’s name and confirms a partial match.',
  }),
});

const addResponse = z
  .object({
    id: z.uuid(),
    nameCheck: z.enum(['VERIFIED', 'PARTIAL', 'UNVERIFIED']),
    customerStatus: recipientSchema.shape.customerStatus,
  })
  .openapi('AddedRecipient');

const refuseAll: MiddlewareHandler<AppEnv> = async () => {
  throw new AppError('UNAUTHENTICATED');
};

export function registerCustomerRecipientRoutes(
  app: OpenAPIHono<AppEnv>,
  deps?: CustomerRouteDeps,
) {
  const guard = deps ? authenticate(deps.auth) : refuseAll;
  app.use('/v1/customer/recipients', guard);
  app.use('/v1/customer/recipients/*', guard);
  app.use('/v1/customer/banks', guard);

  app.openapi(listRoute, async (c) => {
    if (!deps) throw new AppError('UNAUTHENTICATED');
    const actor = c.get('actor');
    if (!actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const data = await withTenant(deps.db, ctx, async (trx) =>
      listRecipients(trx, await deps.keyring.forTenant(trx, ctx.tenantId)),
    );
    return c.json({ data }, 200);
  });
}

/** C6-02 routes, registered after the list (they share its guard). */
export function registerAddRecipientRoutes(app: OpenAPIHono<AppEnv>, deps?: CustomerRouteDeps) {
  const need = <T>(value: T | undefined): T => {
    if (!value) throw new AppError('PROVIDER_UNAVAILABLE');
    return value;
  };

  app.openapi(banksRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { country } = c.req.valid('query');
    const data = await withTenant(deps.db, ctx, (trx) => listBanks(trx, country));
    return c.json({ data }, 200);
  });

  app.openapi(nameEnquiryRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    // Review Focus 4 (P9-04): no provider call for a customer who may not send yet.
    await withTenant(deps.db, ctx, (trx) => assertActiveCustomer(trx, ctx.customerId ?? ''));
    return c.json(await checkAccount(need(deps.nameEnquiry), ctx, c.req.valid('json')), 200);
  });

  // Rule 5 (11 §1: recipients): Idempotency-Key required, so a retried tap never adds two.
  const idem: MiddlewareHandler<AppEnv> = async (c, next) => {
    const store = need(deps?.idempotency);
    return idempotency({
      store,
      required: true,
      context: (cc) => {
        const actor = cc.get('actor');
        return actor ? tenantContextOf(actor) : null;
      },
    })(c, next);
  };

  const addRoute = createRoute({
    method: 'post',
    path: '/v1/customer/recipients',
    tags: ['customer'],
    summary: 'Add a Nigerian bank recipient after the name check (C6-02, M10, M18)',
    security: [{ bearer: [] }],
    middleware: [requireCustomer(), idem] as const,
    request: {
      headers: z.object({
        'idempotency-key': z.string().min(8).max(128),
        ...STEP_UP_HEADER_SCHEMA,
      }),
      body: { content: { 'application/json': { schema: addBody } } },
    },
    responses: {
      201: {
        description: 'Saved: VERIFIED (name matched or partial match confirmed) or UNVERIFIED',
        content: { 'application/json': { schema: addResponse } },
      },
      ...problems({
        400: 'Invalid request or missing Idempotency-Key',
        401: 'Not signed in',
        403: 'Not a customer, CUSTOMER_NOT_ACTIVE, CUSTOMER_FROZEN, or STEP_UP_REQUIRED (🔐: verify the emailed code, repeat with X-Step-Up-Token)',
        409: 'IDEMPOTENCY_KEY_REUSED / IDEMPOTENCY_KEY_IN_USE',
        422: 'INVALID_ACCOUNT_NUMBER, BANK_DISABLED, or NAME_MISMATCH (confirmable: true when the customer may confirm a partial match)',
        503: 'PROVIDER_UNAVAILABLE',
      }),
    },
  });

  app.openapi(addRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { requestId, ip, userAgent } = c.get('ctx');
    const body = c.req.valid('json');
    // 🔐 (11 §3, 13 §2: adding a recipient is a step-up action, OQ-72). The token is bound to this
    // very payee (bank and account number, as a keyed hash: the number itself is never in the
    // action), so a code approved for one payee cannot add another. The body is already validated.
    const payeeKey = await withTenant(deps.db, ctx, async (trx) => {
      // Review Focus 4 (P9-04): refused before any code is sent or the provider is asked.
      await assertActiveCustomer(trx, ctx.customerId ?? '');
      return searchHash(
        await deps.keyring.forTenant(trx, ctx.tenantId),
        RECIPIENT_FIELD.accountNumber,
        `${body.bankCode}|${body.accountNumber}`,
      );
    });
    const added = await requireStepUp(
      c,
      deps.stepUp,
      ctx,
      `recipient.add:${payeeKey}`,
      (check) =>
        addRecipient(
          need(deps.nameEnquiry),
          ctx,
          { requestId, ip, userAgent },
          body,
          (fn) =>
            withTenant(deps.db, ctx, async (trx) =>
              fn(trx, await deps.keyring.forTenant(trx, ctx.tenantId)),
            ),
          check,
        ),
      async () => ({
        kind: 'recipient',
        payee: `${body.firstName} ${body.lastName} ••••${body.accountNumber.slice(-4)}`,
      }),
    );
    return c.json(
      {
        id: added.id,
        nameCheck: added.nameCheck,
        customerStatus: customerRecipientView(added.status),
      },
      201,
    );
  });
}
