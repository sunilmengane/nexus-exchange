// story: T3-01, T3-02, P8-03 · screen: T02 · 11 §3.3 (GET /v1/tenant/transfers, /{id}, POST
// /{id}/actions/escalate) · 02 §4.2 · rules 4, 11, 12 · The tenant console's transaction list and detail. Tenant staff with tenant.transfer.read
// only; every query runs in withTenant() for the caller's own tenant. Opening one transfer is a
// sensitive read and writes an audit event. Mounted after the tenant customer routes, which put
// authenticate() (AAL2 for staff) on all of /v1/tenant/*.
import { AppError } from '@nexus/core';
import type { MiddlewareHandler } from 'hono';
import { withTenant, type Transaction } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { RecentReads, recordAudit, type AuditDb } from '../../modules/audit';
import {
  REFUND_NOT_AVAILABLE,
  TENANT_TRANSFER_FILTERS,
  cancelForRefund,
  getTenantTransfer,
  listTenantTransfers,
  decideCase,
  releaseHold,
  requestFxRebook,
  requestPayoutNotFound,
  retryPayout,
  startRefund,
} from '../../modules/transfers';
import { firstLineCaseOf, lockOpenCaseOf, screeningDecidable } from '../../modules/compliance';
import { tenantComplianceMode } from '../../modules/tenancy';
import { requirePermission, tenantContextOf } from '../auth';
import type { AppEnv } from '../context';
import { idempotency } from '../idempotency';
import { problemSchema } from '../problem';
import { requireStepUp } from '../step-up';
import { STEP_UP_HEADER_SCHEMA } from '../step-up-schema';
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
      .array(
        z.enum(['RELEASE', 'ESCALATE', 'REFUND', 'RETRY_PAYOUT', 'REBOOK_FX', 'PAYOUT_NOT_FOUND']),
      )
      .openapi({
        description:
          'Staff actions accepted now (rule 14): RELEASE while a hold may be released by the caller (tenant.compliance.review, tenant in FIRST_LINE mode, its review still with the first line, and not a screening potential match, which only the MLRO clears: EC-CO-06); ESCALATE while that review is still with the first line (it hands it on); REFUND while the caller (tenant.transfer.action) may start or move on a refund of this transfer; RETRY_PAYOUT after liquidity came back or a payout was held back (not while a screening match holds it); REBOOK_FX once after the provider refused to sell the currency; PAYOUT_NOT_FOUND after two hours of not knowing whether the partner has the payout, while no such request is open (needs a second approver).',
      }),
    refund: z
      .object({ status: z.string(), attempt: z.number().int().positive() })
      .nullable()
      .openapi({
        description:
          'The transfer’s refund in progress, if any: its status (e.g. PENDING_APPROVAL, SUBMITTED, FAILED) and attempt. Never a reason (rule 12).',
      }),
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

/** Most a chip counts; a chip that reaches it reads "200+" in the console. */
export const COUNT_CAP = 200;

const countsRoute = createRoute({
  method: 'get',
  path: '/v1/tenant/transfers/counts',
  tags: ['tenant'],
  summary: 'Transfers per filter chip, capped (T02 chips). Not audited.',
  description: `Each count stops at ${COUNT_CAP} (the chip then reads "${COUNT_CAP}+"). The page's own list call is the one audited search; this one is not, so a page view writes at most one transfer.search event.`,
  security: [{ bearer: [] }],
  middleware: [canRead] as const,
  request: { query: z.object({ q: z.string().trim().max(60).default('') }) },
  responses: {
    200: {
      description: 'Counts by filter',
      content: {
        'application/json': {
          schema: z
            .object({
              counts: z.record(z.enum(TENANT_TRANSFER_FILTERS), z.number().int().nonnegative()),
              cap: z.number().int(),
            })
            .openapi('TenantTransferCounts'),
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

const RELEASE_PERMISSION = 'tenant.compliance.review';

const releaseRoute = createRoute({
  method: 'post',
  path: '/v1/tenant/transfers/{id}/release',
  tags: ['tenant'],
  summary: 'Release a held transfer after review (T3-03, 04b T4-03)',
  description:
    'First-line compliance only: the tenant must be in FIRST_LINE mode and the caller hold tenant.compliance.review. A step-up is required (🔐, OQ-80): without a valid X-Step-Up-Token the answer is 403 STEP_UP_REQUIRED and the transfer stays on hold. The reason is audited and never shown to the customer. The transfer moves to READY_FOR_FX and the worker continues it.',
  security: [{ bearer: [] }],
  middleware: [requirePermission(RELEASE_PERMISSION)] as const,
  request: {
    params: z.object({ id: z.uuid() }),
    headers: z.object({
      'idempotency-key': z.string().min(8).max(128),
      ...STEP_UP_HEADER_SCHEMA,
    }),
    body: {
      content: {
        'application/json': {
          schema: z.object({ reason: z.string().trim().min(10).max(500) }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Released; the transfer as staff now see it',
      content: { 'application/json': { schema: detailSchema } },
    },
    ...errors,
    404: problem('Unknown transfer, or another tenant’s'),
    409: problem(
      'Not a releasable hold (not ON_HOLD, or screening is incomplete), or the Idempotency-Key is reused or in use',
    ),
  },
});

const escalateRoute = createRoute({
  method: 'post',
  path: '/v1/tenant/transfers/{id}/actions/escalate',
  tags: ['tenant'],
  summary: 'Hand the review of a held transfer on (P8-03, 07 §9, EC-CO-06)',
  description:
    'First-line compliance only: the tenant must be in FIRST_LINE mode and the caller hold tenant.compliance.review. Offered (ESCALATE in actions) while the review of the hold is still with the first line; a screening potential match must be handed on, never released (EC-CO-06). Not 🔐 in 11 §3: no money moves and the transfer stays on hold. The reason is audited and never shown to the customer. Afterwards the tenant offers no action on the hold.',
  security: [{ bearer: [] }],
  middleware: [requirePermission(RELEASE_PERMISSION)] as const,
  request: {
    params: z.object({ id: z.uuid() }),
    headers: z.object({ 'idempotency-key': z.string().min(8).max(128) }),
    body: {
      content: {
        'application/json': {
          schema: z.object({ reason: z.string().trim().min(10).max(500) }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Handed on; the transfer as staff now see it',
      content: { 'application/json': { schema: detailSchema } },
    },
    ...errors,
    404: problem('Unknown transfer, or another tenant’s'),
    409: problem(
      'Not a hold whose review is with the first line, or the Idempotency-Key is reused or in use',
    ),
  },
});

const REFUND_PERMISSION = 'tenant.transfer.action';

const refundRoute = createRoute({
  method: 'post',
  path: '/v1/tenant/transfers/{id}/refund',
  tags: ['tenant'],
  summary: 'Refund a transfer (T3-05, P6-04)',
  description:
    'Staff with tenant.transfer.action. Before the currency is bought the customer gets everything back; after it, the refund is at today’s rate and the fee follows the refund.fee_refund_after_fx setting (BR-RF-01, BR-RF-02). The money goes back the way it came (BR-RF-06). A refund above refund.maker_checker_threshold_gbp waits for a second person (BR-RF-08). A step-up is required (🔐): without a valid X-Step-Up-Token the answer is 403 STEP_UP_REQUIRED. A transfer that cannot be refunded now answers 409 with one fixed message, whatever the reason (rule 12). Repeating the request, or the same Idempotency-Key, refunds once.',
  security: [{ bearer: [] }],
  middleware: [requirePermission(REFUND_PERMISSION)] as const,
  request: {
    params: z.object({ id: z.uuid() }),
    headers: z.object({
      'idempotency-key': z.string().min(8).max(128),
      ...STEP_UP_HEADER_SCHEMA,
    }),
    body: {
      content: {
        'application/json': {
          schema: z
            .object({
              kind: z.enum(['FULL', 'PARTIAL']).default('FULL'),
              amountMinor: z
                .string()
                .regex(/^[1-9]\d{0,17}$/)
                .optional()
                .openapi({ description: 'PARTIAL only: minor units of the send currency.' }),
              reason: z.string().trim().min(10).max(500),
            })
            .refine((b) => (b.kind === 'PARTIAL') === (b.amountMinor !== undefined), {
              message: 'amountMinor goes with kind PARTIAL only',
              path: ['amountMinor'],
            }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'The refund is started or moved on; the transfer as staff now see it',
      content: { 'application/json': { schema: detailSchema } },
    },
    ...errors,
    404: problem('Unknown transfer, or another tenant’s'),
    409: problem(
      'This transfer cannot be refunded now (one fixed message), or the Idempotency-Key is reused or in use',
    ),
  },
});

const PAYOUT_ACTIONS = ['retry-payout', 'rebook-fx', 'payout-not-found'] as const;
/** The `actions` entry that offers each action (rule 14). */
const OFFERED_AS = {
  'retry-payout': 'RETRY_PAYOUT',
  'rebook-fx': 'REBOOK_FX',
  'payout-not-found': 'PAYOUT_NOT_FOUND',
} as const;

const payoutActionRoute = createRoute({
  method: 'post',
  path: '/v1/tenant/transfers/{id}/actions/{action}',
  tags: ['tenant'],
  summary: 'Ops action on a payout or a currency purchase that needs a person (P4-04)',
  description:
    'Staff with tenant.transfer.action, with a reason, a step-up token (🔐) and an Idempotency-Key; audited. retry-payout: liquidity came back (AWAITING_LIQUIDITY) or a held-back payout is looked at again; it never resends a payout that is in flight or unknown (BR-TR-24). rebook-fx: buys the currency again, once, under a new reference, after the provider refused (OQ-77a). payout-not-found: the partner says it has no such payout; only after two hours of not knowing, and it files an approval request that a DIFFERENT person decides (Review-4); nothing is sent until they approve and the partner is asked once more by our reference. A transfer the action does not fit answers 409.',
  security: [{ bearer: [] }],
  middleware: [requirePermission('tenant.transfer.action')] as const,
  request: {
    params: z.object({ id: z.uuid(), action: z.enum(PAYOUT_ACTIONS) }),
    headers: z.object({
      'idempotency-key': z.string().min(8).max(128),
      ...STEP_UP_HEADER_SCHEMA,
    }),
    body: {
      content: {
        'application/json': { schema: z.object({ reason: z.string().trim().min(10).max(500) }) },
      },
    },
  },
  responses: {
    200: {
      description: 'Done or asked for; the transfer as staff now see it',
      content: { 'application/json': { schema: detailSchema } },
    },
    ...errors,
    404: problem('Unknown transfer, or another tenant’s'),
    409: problem('The action does not fit this transfer now, or the Idempotency-Key is reused'),
  },
});

/** The console's open panel re-reads itself every few seconds; see `backgroundRepeat` below. */
const BACKGROUND_HEADER = 'x-background-refresh';
const BACKGROUND_WINDOW_MS = 60_000;

export function registerTenantTransferRoutes(app: OpenAPIHono<AppEnv>, deps?: TenantRouteDeps) {
  // OQ-81: a re-read marked as background by the console is not audited again while the same staff
  // member's earlier audited read of the same thing is under a minute old. The first read, a read
  // after a minute, and any read without the marker are always audited, so the header can only ever
  // drop a repeat of a read that is already in the log (it can never hide a first view).
  const recent = new RecentReads(BACKGROUND_WINDOW_MS);
  const backgroundRepeat = (header: string | undefined, key: string): boolean =>
    header === '1' && recent.isRecent(key);
  const idem: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (!deps?.idempotency) throw new AppError('UNAUTHENTICATED');
    return idempotency({
      store: deps.idempotency,
      required: true,
      context: (cc) => {
        const actor = cc.get('actor');
        return actor ? tenantContextOf(actor) : null;
      },
    })(c, next);
  };
  app.openapi(listRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { filter, q, customerId, cursor, limit } = c.req.valid('query');
    let audited: string | null = null;
    const page = await withTenant(deps.db, ctx, async (trx) => {
      const result = await listTenantTransfers(
        trx,
        await deps.keyring.forTenant(trx, ctx.tenantId),
        ctx,
        { filter, q, customerId: customerId ?? null, cursor: cursor ?? null, limit },
      );
      // That a search ran, and how many it found: never what was typed (it may be a name).
      // The key covers everything that changes what was looked at; a page after the first is always a
      // look of its own, so the marker is ignored for any request with a cursor.
      const searchKey = `search:${ctx.actorId}:${filter}:${customerId ?? ''}:${limit}:${q}`;
      const repeat = !cursor && backgroundRepeat(c.req.header(BACKGROUND_HEADER), searchKey);
      if (q !== '' && !repeat) {
        await recordAudit(trx as Transaction<AuditDb>, ctx, c.get('ctx'), {
          action: 'transfer.search',
          targetType: 'transfer',
          after: { count: result.data.length },
        });
        audited = searchKey;
      }
      return result;
    });
    // Remembered only once the event is committed with the read.
    if (audited) recent.record(audited);
    return c.json(page, 200);
  });

  app.openapi(countsRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { q } = c.req.valid('query');
    const counts = await withTenant(deps.db, ctx, async (trx) => {
      const keys = await deps.keyring.forTenant(trx, ctx.tenantId);
      const entries = [];
      for (const filter of TENANT_TRANSFER_FILTERS) {
        const page = await listTenantTransfers(trx, keys, ctx, {
          filter,
          q,
          customerId: null,
          cursor: null,
          limit: COUNT_CAP,
        });
        // One past the cap tells "exactly 200" from "more": the list returns a next cursor then.
        entries.push([filter, page.data.length + (page.nextCursor ? 1 : 0)] as const);
      }
      return Object.fromEntries(entries) as Record<
        (typeof TENANT_TRANSFER_FILTERS)[number],
        number
      >;
    });
    return c.json({ counts, cap: COUNT_CAP }, 200);
  });

  app.openapi(detailRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { id } = c.req.valid('param');
    let audited: string | null = null;
    const transfer = await withTenant(deps.db, ctx, async (trx) => {
      const keys = await deps.keyring.forTenant(trx, ctx.tenantId);
      const canRelease =
        actor.permissions.has(RELEASE_PERMISSION) &&
        (await tenantComplianceMode(trx)) === 'FIRST_LINE';
      const found = await getTenantTransfer(
        trx,
        keys,
        ctx,
        id,
        canRelease,
        actor.permissions.has(REFUND_PERMISSION),
      );
      // Offer RELEASE only for a hold a person can decide (complete, undecided match; BR-TR-20),
      // while its case is with the first line (an escalated case is the MLRO's, P8-03) and is not
      // a screening potential match (EC-CO-06). ESCALATE while the case is with the first line.
      if (found?.actions.includes('RELEASE')) {
        const firstLine = await firstLineCaseOf(trx, ctx.tenantId, id);
        const releasable =
          firstLine?.release === true && (await screeningDecidable(trx, ctx.tenantId, id));
        found.actions = found.actions.filter(
          (a) => (a !== 'RELEASE' || releasable) && (a !== 'ESCALATE' || firstLine !== null),
        );
      }
      const viewKey = `view:${ctx.actorId}:${id}`;
      if (found && !backgroundRepeat(c.req.header(BACKGROUND_HEADER), viewKey)) {
        await recordAudit(trx as Transaction<AuditDb>, ctx, c.get('ctx'), {
          action: 'transfer.view',
          targetType: 'transfer',
          targetId: id,
        });
        audited = viewKey;
      }
      return found;
    });
    // Remembered only once the event is committed with the read.
    if (audited) recent.record(audited);
    if (!transfer) throw new AppError('NOT_FOUND');
    return c.json(transfer, 200);
  });

  // Permission first, then the Idempotency-Key (a 403 is never stored against a key).
  app.openapi(
    { ...releaseRoute, middleware: [requirePermission(RELEASE_PERMISSION), idem] as const },
    async (c) => {
      const actor = c.get('actor');
      if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
      const ctx = tenantContextOf(actor);
      const { id } = c.req.valid('param');
      const { reason } = c.req.valid('json');
      // 🔐 (11 §3, OQ-80): a release is a compliance decision that moves money on; the token is bound
      // to this staff member and this transfer.
      const released = await requireStepUp(
        c,
        deps.stepUp,
        ctx,
        `transfer.release:${id}`,
        (check) =>
          withTenant(deps.db, ctx, async (trx) => {
            // A tenant that only sees statuses (STATUS_ONLY) has no first-line review to do.
            if ((await tenantComplianceMode(trx)) !== 'FIRST_LINE') {
              throw new AppError('FEATURE_NOT_ENABLED', {
                detail:
                  'This tenant does not review holds itself (compliance mode is not FIRST_LINE).',
              });
            }
            const keys = await deps.keyring.forTenant(trx, ctx.tenantId);
            // Own tenant only (RLS and the tenant filter): another tenant's id is a plain 404.
            if (!(await getTenantTransfer(trx, keys, ctx, id))) throw new AppError('NOT_FOUND');
            const firstLine = await firstLineCaseOf(trx, ctx.tenantId, id);
            // EC-CO-06: a screening potential match is the MLRO's to clear; first line escalates.
            if (firstLine && !firstLine.release) throw new AppError('FORBIDDEN');
            if (!firstLine || !(await screeningDecidable(trx, ctx.tenantId, id))) {
              throw new AppError('INVALID_STATE_TRANSITION');
            }
            // Everything is checked: spend the step-up token (rolled back with the rest on any failure).
            await check(trx);
            // Checks the staff actor and reason, decides the screening match, moves the transfer and
            // writes the history, the outbox event the worker continues from, and the audit event.
            await releaseHold(trx, { ...ctx, permissions: actor.permissions }, id, reason);
            return getTenantTransfer(
              trx,
              keys,
              ctx,
              id,
              true,
              actor.permissions.has(REFUND_PERMISSION),
            );
          }),
        // The emailed code names the transfer it releases (13 §2).
        async () => {
          const found = await withTenant(deps.db, ctx, async (trx) =>
            getTenantTransfer(trx, await deps.keyring.forTenant(trx, ctx.tenantId), ctx, id),
          );
          return found ? { kind: 'release', ref: found.ref } : undefined;
        },
      );
      if (!released) throw new AppError('NOT_FOUND');
      return c.json(released, 200);
    },
  );

  // Permission first, then the Idempotency-Key (a 403 is never stored against a key).
  app.openapi(
    { ...escalateRoute, middleware: [requirePermission(RELEASE_PERMISSION), idem] as const },
    async (c) => {
      const actor = c.get('actor');
      if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
      const ctx = tenantContextOf(actor);
      const { id } = c.req.valid('param');
      const { reason } = c.req.valid('json');
      const escalated = await withTenant(deps.db, ctx, async (trx) => {
        if ((await tenantComplianceMode(trx)) !== 'FIRST_LINE') {
          throw new AppError('FEATURE_NOT_ENABLED', {
            detail: 'This tenant does not review holds itself (compliance mode is not FIRST_LINE).',
          });
        }
        const keys = await deps.keyring.forTenant(trx, ctx.tenantId);
        // Own tenant only (RLS and the tenant filter): another tenant's id is a plain 404.
        if (!(await getTenantTransfer(trx, keys, ctx, id))) throw new AppError('NOT_FOUND');
        // The case, locked, read as the tenant pool may (no reason, rule 12).
        const open = await lockOpenCaseOf(trx, ctx.tenantId, id, 'tenant');
        if (!open || open.level !== 'FIRST_LINE' || open.frozen) {
          throw new AppError('INVALID_STATE_TRANSITION');
        }
        // Checks the staff actor, permission, mode and reason; moves the case to the MLRO with the
        // MLRO's clock; writes the case event and the audit event (the tenant's own log: it is the
        // first line's own action).
        await decideCase(
          trx,
          { ...ctx, permissions: actor.permissions },
          open.id,
          'ESCALATE',
          reason,
        );
        return getTenantTransfer(
          trx,
          keys,
          ctx,
          id,
          true,
          actor.permissions.has(REFUND_PERMISSION),
        );
      });
      if (!escalated) throw new AppError('NOT_FOUND');
      // Nothing is left for the first line to do with this hold.
      escalated.actions = escalated.actions.filter((a) => a !== 'RELEASE' && a !== 'ESCALATE');
      return c.json(escalated, 200);
    },
  );

  // Permission first, then the Idempotency-Key (a 403 is never stored against a key).
  app.openapi(
    { ...refundRoute, middleware: [requirePermission(REFUND_PERMISSION), idem] as const },
    async (c) => {
      const actor = c.get('actor');
      if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
      const ctx = tenantContextOf(actor);
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');
      // Policy first, outside any transaction (the settings service has its own connection).
      if (!deps.settings) throw new AppError('PROVIDER_UNAVAILABLE');
      const threshold = (await deps.settings.get('refund.maker_checker_threshold_gbp')) as {
        minor: bigint;
      };
      const refunded = await requireStepUp(
        c,
        deps.stepUp,
        ctx,
        `transfer.refund:${id}`,
        (check) =>
          withTenant(deps.db, ctx, async (trx) => {
            const keys = await deps.keyring.forTenant(trx, ctx.tenantId);
            // Own tenant only (RLS and the tenant filter): another tenant's id is a plain 404.
            const before = await getTenantTransfer(trx, keys, ctx, id, false, true);
            if (!before) throw new AppError('NOT_FOUND');
            // One fixed answer for anything that is not a refundable state (BR-RF-06, rule 12).
            if (!before.actions.includes('REFUND')) {
              throw new AppError('INVALID_STATE_TRANSITION', { detail: REFUND_NOT_AVAILABLE });
            }
            // Everything is checked: spend the step-up token (rolled back with the rest on any failure).
            await check(trx);
            // Before or after FX, staff cancel through the state machine (BR-RF-01, BR-RF-02).
            await cancelForRefund(trx, ctx, id);
            await startRefund(
              trx,
              ctx,
              id,
              {
                kind: body.kind,
                ...(body.amountMinor !== undefined && { amountMinor: BigInt(body.amountMinor) }),
                reason: body.reason,
                initiator: 'STAFF',
              },
              {
                policy: { thresholdGbpMinor: threshold.minor },
                ...(deps.approvals && { approvals: deps.approvals }),
                actor: { accountId: actor.accountId, permissions: actor.permissions },
                meta: c.get('ctx'),
              },
            );
            return getTenantTransfer(
              trx,
              keys,
              ctx,
              id,
              actor.permissions.has(RELEASE_PERMISSION) &&
                (await tenantComplianceMode(trx)) === 'FIRST_LINE',
              true,
            );
          }),
        // The emailed code names the transfer it refunds (13 §2).
        async () => {
          const found = await withTenant(deps.db, ctx, async (trx) =>
            getTenantTransfer(trx, await deps.keyring.forTenant(trx, ctx.tenantId), ctx, id),
          );
          return found ? { kind: 'refund', ref: found.ref } : undefined;
        },
      );
      if (!refunded) throw new AppError('NOT_FOUND');
      return c.json(refunded, 200);
    },
  );

  // Permission first, then the Idempotency-Key (a 403 is never stored against a key).
  app.openapi(
    { ...payoutActionRoute, middleware: [requirePermission(REFUND_PERMISSION), idem] as const },
    async (c) => {
      const actor = c.get('actor');
      if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
      const ctx = tenantContextOf(actor);
      const { id, action } = c.req.valid('param');
      const { reason } = c.req.valid('json');
      const done = await requireStepUp(
        c,
        deps.stepUp,
        ctx,
        `transfer.${action}:${id}`,
        (check) =>
          withTenant(deps.db, ctx, async (trx) => {
            const keys = await deps.keyring.forTenant(trx, ctx.tenantId);
            // Own tenant only (RLS and the tenant filter): another tenant's id is a plain 404.
            const before = await getTenantTransfer(trx, keys, ctx, id, false, true);
            if (!before) throw new AppError('NOT_FOUND');
            if (!before.actions.includes(OFFERED_AS[action])) {
              throw new AppError('INVALID_STATE_TRANSITION');
            }
            // Everything is checked: spend the step-up token (rolled back with the rest on any failure).
            await check(trx);
            const meta = c.get('ctx');
            if (action === 'retry-payout') await retryPayout(trx, ctx, id, { reason }, meta);
            else if (action === 'rebook-fx') await requestFxRebook(trx, ctx, id, { reason }, meta);
            else {
              await requestPayoutNotFound(
                trx,
                ctx,
                id,
                { reason },
                {
                  ...(deps.approvals && { approvals: deps.approvals }),
                  actor: { accountId: actor.accountId, permissions: actor.permissions },
                  meta,
                },
              );
            }
            return getTenantTransfer(
              trx,
              keys,
              ctx,
              id,
              actor.permissions.has(RELEASE_PERMISSION) &&
                (await tenantComplianceMode(trx)) === 'FIRST_LINE',
              true,
            );
          }),
        async () => {
          const found = await withTenant(deps.db, ctx, async (trx) =>
            getTenantTransfer(trx, await deps.keyring.forTenant(trx, ctx.tenantId), ctx, id),
          );
          return found ? { kind: 'payout', ref: found.ref } : undefined;
        },
      );
      if (!done) throw new AppError('NOT_FOUND');
      return c.json(done, 200);
    },
  );
}
