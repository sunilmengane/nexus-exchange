// story: T3-01, T3-02 · screen: T02 · 11 §3.3 (GET /v1/tenant/transfers, /{id}) · 02 §4.2 · rules 4,
// 11, 12 · The tenant console's transaction list and detail. Tenant staff with tenant.transfer.read
// only; every query runs in withTenant() for the caller's own tenant. Opening one transfer is a
// sensitive read and writes an audit event. Mounted after the tenant customer routes, which put
// authenticate() (AAL2 for staff) on all of /v1/tenant/*.
import { AppError } from '@nexus/core';
import { withTenant, type Transaction } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { recordAudit, type AuditDb } from '../../modules/audit';
import {
  TENANT_TRANSFER_FILTERS,
  getTenantTransfer,
  listTenantTransfers,
} from '../../modules/transfers';
import { requirePermission, tenantContextOf } from '../auth';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';
import type { TenantRouteDeps } from './tenant-customers';

const moneySchema = z.object({
  amountMinor: z.string().regex(/^-?\d+$/),
  currency: z.string().length(3),
});

const transferSchema = z
  .object({
    id: z.uuid(),
    ref: z.string().openapi({ example: 'NX-261203-7KQ2MZ' }),
    customer: z.object({ id: z.uuid(), name: z.string(), country: z.string().length(2) }),
    recipient: z.object({ name: z.string(), country: z.string().length(2), bankName: z.string() }),
    send: moneySchema,
    receive: moneySchema,
    payInMethod: z.enum(['OPEN_BANKING', 'CARD', 'BANK_TRANSFER', 'WALLET']),
    staffStatus: z.object({
      label: z.string(),
      tone: z.enum(['success', 'info', 'danger', 'warning', 'neutral']),
      group: z.enum(['IN_PROGRESS', 'ON_HOLD', 'NEEDS_ACTION', 'DELIVERED', 'REFUNDED', 'CLOSED']),
    }),
    createdAt: z.iso.datetime(),
  })
  .openapi('TenantTransfer');

const detailSchema = transferSchema
  .extend({
    recipient: transferSchema.shape.recipient.extend({
      accountMasked: z.string().openapi({ example: '••••6785' }),
      nameCheck: z.enum(['MATCHED', 'NOT_CHECKED']),
    }),
    quote: z.object({
      fee: moneySchema,
      total: moneySchema,
      customerRate: z.string(),
      tenantMarginBps: z.number().int(),
      tenantRevenue: moneySchema,
      clientRevenue: moneySchema.optional().openapi({
        description: 'Only with tenant.showClientMargin; not sent yet.',
      }),
    }),
    payment: z.object({ instrument: z.string().nullable().openapi({ example: 'Visa ••4410' }) }),
    timeline: z.array(
      z.object({
        event: z.string(),
        state: z.enum(['DONE', 'CURRENT', 'FAILED']),
        at: z.iso.datetime(),
        actor: z.object({
          type: z.enum(['CUSTOMER', 'STAFF', 'SYSTEM', 'PARTNER']),
          name: z.string().nullable(),
        }),
      }),
    ),
    payoutAttempts: z.array(
      z.object({
        attempt: z.number().int().positive(),
        partner: z.string(),
        partnerRef: z.string(),
        result: z.enum(['SUBMITTED', 'ACCEPTED', 'REJECTED']),
        partnerMessage: z.string().nullable(),
        at: z.iso.datetime(),
      }),
    ),
    compliance: z.object({
      status: z.enum(['NOT_CHECKED', 'CHECKING', 'IN_REVIEW', 'CLEARED', 'CLOSED']),
      caseRef: z.string().nullable(),
    }),
    actions: z
      .array(z.string())
      .openapi({ description: 'Staff actions accepted now (rule 14). None yet.' }),
  })
  .openapi('TenantTransferDetail');

const problem = (description: string) => ({
  description,
  content: { 'application/problem+json': { schema: problemSchema } },
});
const errors = {
  400: problem('Invalid query'),
  401: problem('Not signed in'),
  403: problem('Not allowed'),
} as const;

const canRead = requirePermission('tenant.transfer.read');

const listRoute = createRoute({
  method: 'get',
  path: '/v1/tenant/transfers',
  tags: ['tenant'],
  summary: 'Transfers of the signed-in staff member’s tenant (T02)',
  security: [{ bearer: [] }],
  middleware: [canRead] as const,
  request: {
    query: z.object({
      filter: z.enum(TENANT_TRANSFER_FILTERS).default('ALL'),
      q: z.string().trim().max(60).default('').openapi({
        description:
          'Reference, customer name, recipient name or amount sent. Names are encrypted, so a search compares only the newest 2,000 transfers. Each search is audited (count only).',
      }),
      customerId: z.uuid().optional(),
      cursor: z.uuid().optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50),
    }),
  },
  responses: {
    200: {
      description: 'A page of transfers',
      content: {
        'application/json': {
          schema: z
            .object({ data: z.array(transferSchema), nextCursor: z.uuid().nullable() })
            .openapi('TenantTransferPage'),
        },
      },
    },
    ...errors,
  },
});

const detailRoute = createRoute({
  method: 'get',
  path: '/v1/tenant/transfers/{id}',
  tags: ['tenant'],
  summary: 'One transfer, masked (T02 panel). Audited.',
  security: [{ bearer: [] }],
  middleware: [canRead] as const,
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: {
      description: 'The transfer',
      content: { 'application/json': { schema: detailSchema } },
    },
    ...errors,
    404: problem('Unknown transfer, or another tenant’s (never 403: existence does not leak)'),
  },
});

export function registerTenantTransferRoutes(app: OpenAPIHono<AppEnv>, deps?: TenantRouteDeps) {
  app.openapi(listRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { filter, q, customerId, cursor, limit } = c.req.valid('query');
    const page = await withTenant(deps.db, ctx, async (trx) => {
      const result = await listTenantTransfers(
        trx,
        await deps.keyring.forTenant(trx, ctx.tenantId),
        ctx,
        { filter, q, customerId: customerId ?? null, cursor: cursor ?? null, limit },
      );
      // That a search ran, and how many it found: never what was typed (it may be a name).
      if (q !== '') {
        await recordAudit(trx as Transaction<AuditDb>, ctx, c.get('ctx'), {
          action: 'transfer.search',
          targetType: 'transfer',
          after: { count: result.data.length },
        });
      }
      return result;
    });
    return c.json(page, 200);
  });

  app.openapi(detailRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { id } = c.req.valid('param');
    const transfer = await withTenant(deps.db, ctx, async (trx) => {
      const keys = await deps.keyring.forTenant(trx, ctx.tenantId);
      const found = await getTenantTransfer(trx, keys, ctx, id);
      if (found) {
        await recordAudit(trx as Transaction<AuditDb>, ctx, c.get('ctx'), {
          action: 'transfer.view',
          targetType: 'transfer',
          targetId: id,
        });
      }
      return found;
    });
    if (!transfer) throw new AppError('NOT_FOUND');
    return c.json(transfer, 200);
  });
}
