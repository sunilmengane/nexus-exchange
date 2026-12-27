// story: T4-01 · screen: /t/{slug}/compliance/kyc (23 §3) · 04b T4-01 · 00 CF-08 · OQ-108 ·
// rules 4, 11, 12, 14 · The tenant's first-line KYC review queue: its own applicants waiting for a
// person (RLS keeps it to the tenant), one applicant with its checks, the watermarked view of a
// document image (reason required, access-logged), and the first line's decision (🔐 step-up).
// tenant.compliance.review only. The /v1/tenant/* auth comes from the tenant routes (deps.tenant);
// these routes have their own deps field (`tenantKyc`) and refuse every call without it.
import { AppError } from '@nexus/core';
import { createRoute, type OpenAPIHono } from '@hono/zod-openapi';
import { withTenant, type Kysely, type Transaction } from '@nexus/db';
import { recordAudit, type AuditDb } from '../../modules/audit';
import { FIRST_LINE_PERMISSION } from '../../modules/compliance';
import { viewDocument } from '../../modules/documents';
import type { StepUpService } from '../../modules/identity';
import type { ObjectStoragePort } from '../../modules/integrations';
import {
  decideReview,
  getReview,
  listReviews,
  reviewChecks,
  type Reviewer,
} from '../../modules/kyc';
import type { SettingsService } from '../../modules/platform-settings';
import type { TenantKeyring } from '../../security';
import { requirePermission, tenantContextOf } from '../auth';
import type { AppEnv } from '../context';
import {
  decisionBodySchema,
  detailView,
  documentParam,
  documentViewSchema,
  idParam,
  itemsView,
  problem,
  reviewDetailSchema,
  reviewItemSchema,
  slaHoursOf,
  viewBodySchema,
} from '../kyc-review-schema';
import { STEP_UP_HEADER_SCHEMA } from '../step-up-schema';
import { requireStepUp } from '../step-up';
import { z } from '@hono/zod-openapi';

export interface TenantKycRouteDeps {
  /** app_user pool (DATABASE_URL). */
  db: Kysely<unknown>;
  keyring: TenantKeyring;
  settings: Pick<SettingsService, 'get'>;
  /** 🔐 decisions need a step-up token; without the service they answer 503. */
  stepUp?: StepUpService;
  /** Signed view links of document images. */
  storage: Pick<ObjectStoragePort, 'signedDownloadUrl'>;
  now?: () => Date;
}

const FIRST_LINE: Reviewer = { level: 'FIRST_LINE' };
const canReview = requirePermission(FIRST_LINE_PERMISSION);
const errors = {
  401: problem('Not signed in'),
  403: problem('Not the tenant’s first line'),
} as const;

const listRoute = createRoute({
  method: 'get',
  path: '/v1/tenant/compliance/kyc',
  tags: ['tenant'],
  summary: 'ID checks waiting for a person, oldest first, with their SLA (T4-01)',
  security: [{ bearer: [] }],
  middleware: [canReview] as const,
  responses: {
    200: {
      description: 'The queue',
      content: { 'application/json': { schema: z.object({ data: z.array(reviewItemSchema) }) } },
    },
    ...errors,
  },
});

const detailRoute = createRoute({
  method: 'get',
  path: '/v1/tenant/compliance/kyc/{id}',
  tags: ['tenant'],
  summary: 'One applicant: checks, provider labels, screening, review history; the view is audited',
  security: [{ bearer: [] }],
  middleware: [canReview] as const,
  request: { params: idParam },
  responses: {
    200: {
      description: 'The applicant',
      content: { 'application/json': { schema: reviewDetailSchema } },
    },
    ...errors,
    404: problem('Unknown applicant'),
  },
});

const decisionRoute = createRoute({
  method: 'post',
  path: '/v1/tenant/compliance/kyc/{id}/decision',
  tags: ['tenant'],
  summary: 'Approve (tier), request information, reject (reason code) or escalate to the MLRO 🔐',
  security: [{ bearer: [] }],
  middleware: [canReview] as const,
  request: {
    params: idParam,
    headers: z.object({ ...STEP_UP_HEADER_SCHEMA }),
    body: { content: { 'application/json': { schema: decisionBodySchema } }, required: true },
  },
  responses: {
    200: {
      description: 'The item now',
      content: { 'application/json': { schema: reviewItemSchema } },
    },
    400: problem('VALIDATION_FAILED'),
    401: problem('Not signed in'),
    403: problem(
      'Not the first line, not theirs to decide (escalated, MLRO, tier 3), or STEP_UP_REQUIRED',
    ),
    404: problem('Unknown applicant'),
    409: problem('Not waiting for a review any more'),
  },
});

const viewRoute = createRoute({
  method: 'post',
  path: '/v1/tenant/compliance/kyc/{id}/documents/{documentId}/view',
  tags: ['tenant'],
  summary: 'Open a document image in the watermarked viewer (reason required, access-logged)',
  security: [{ bearer: [] }],
  middleware: [canReview] as const,
  request: {
    params: documentParam,
    body: { content: { 'application/json': { schema: viewBodySchema } }, required: true },
  },
  responses: {
    200: {
      description: 'A short-lived link',
      content: { 'application/json': { schema: documentViewSchema } },
    },
    ...errors,
    404: problem('Unknown applicant or document'),
  },
});

export function registerTenantKycReviewRoutes(app: OpenAPIHono<AppEnv>, deps?: TenantKycRouteDeps) {
  const setup = (c: Parameters<Parameters<typeof app.openapi>[1]>[0]) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const rc = c.get('ctx');
    return {
      deps,
      ctx: tenantContextOf(actor),
      meta: { requestId: rc.requestId, ip: rc.ip, userAgent: rc.userAgent },
      now: deps.now?.() ?? new Date(),
    };
  };

  app.openapi(listRoute, async (c) => {
    const { deps: d, ctx, meta, now } = setup(c);
    const sla = await slaHoursOf(d.settings);
    const data = await withTenant(d.db, ctx, async (trx) => {
      const items = await listReviews(trx, { sla, now, level: 'FIRST_LINE' });
      // A sensitive read (rule 11): who looked at the queue, and how many items it showed.
      await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
        action: 'kyc.review.list',
        targetType: 'kyc_applicant',
        after: { level: 'FIRST_LINE', count: items.length },
      });
      return itemsView(trx, (tenantId) => d.keyring.forTenant(trx, tenantId), items, FIRST_LINE);
    });
    return c.json({ data }, 200);
  });

  app.openapi(detailRoute, async (c) => {
    const { deps: d, ctx, meta, now } = setup(c);
    const { id } = c.req.valid('param');
    const sla = await slaHoursOf(d.settings);
    const detail = await withTenant(d.db, ctx, async (trx) => {
      const item = await getReview(trx, id, { sla, now });
      // The first line reads its own items only; the MLRO's are not shown (rule 12, OQ-203).
      if (!item || item.level !== 'FIRST_LINE') return null;
      // A sensitive read (rule 11).
      await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
        action: 'kyc.review.view',
        targetType: 'kyc_applicant',
        targetId: id,
      });
      return detailView(trx, await d.keyring.forTenant(trx, ctx.tenantId), item, FIRST_LINE);
    });
    if (!detail) throw new AppError('NOT_FOUND');
    return c.json(detail, 200);
  });

  app.openapi(decisionRoute, async (c) => {
    const { deps: d, ctx, meta, now } = setup(c);
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    const sla = await slaHoursOf(d.settings);
    const after = await requireStepUp(
      c,
      d.stepUp,
      ctx,
      `kyc.review:${id}:${body.decision}`,
      (check) =>
        withTenant(d.db, ctx, (trx) =>
          decideReview(trx, ctx, meta, FIRST_LINE, id, body.decision, body, {
            sla,
            now,
            stepUp: check,
          }),
        ),
    );
    const [view] = await withTenant(d.db, ctx, (trx) =>
      itemsView(trx, (tenantId) => d.keyring.forTenant(trx, tenantId), [after], FIRST_LINE),
    );
    if (!view) throw new AppError('NOT_FOUND');
    return c.json(view, 200);
  });

  app.openapi(viewRoute, async (c) => {
    const { deps: d, ctx, meta, now } = setup(c);
    const { id, documentId } = c.req.valid('param');
    const { reason } = c.req.valid('json');
    const shown = await withTenant(d.db, ctx, async (trx) => {
      // Only the images of this applicant's checks (RLS: this tenant's).
      const item = await getReview(trx, id, { sla: await slaHoursOf(d.settings), now });
      if (!item || item.level !== 'FIRST_LINE') return null;
      const checks = await reviewChecks(trx, id);
      if (!checks.some((k) => k.documentId === documentId)) return null;
      const shown = await viewDocument(trx, ctx, d.storage, documentId, reason, now);
      if (shown) {
        await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
          action: 'document.view',
          targetType: 'document',
          targetId: documentId,
          after: { applicantId: id, reason, watermarkId: shown.watermarkId },
        });
      }
      return shown;
    });
    if (!shown) throw new AppError('NOT_FOUND');
    return c.json(shown, 200);
  });
}
