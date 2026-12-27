// story: T4-01 · screen: /admin/compliance/kyc (23 §3) · 04b T4-01 · 00 CF-08 · OQ-108, OQ-204 ·
// rules 4, 11, 12, 14 · The Client's MLRO side of the KYC review queue: every tenant's applicants
// waiting for a person (the MLRO sees them all, OQ-204), one applicant, the watermarked document
// view and the MLRO's decision (tier 3 is the MLRO's only). platform.compliance.mlro only, on the
// platform pool. Its auth middleware covers /v1/platform/compliance/kyc only (lesson I-5) and its
// deps field is its own (`platformKyc`). OQ-90 (d) applies: no step-up yet (the step-up service is
// bound to a tenant); AAL2 from authenticate(), the MLRO permission and an audit event instead.
import { AppError } from '@nexus/core';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { Kysely, TenantContext, Transaction } from '@nexus/db';
import { withPlatform } from '@nexus/db/platform';
import type { Context, MiddlewareHandler } from 'hono';
import { recordPlatformAudit, type AuditDb } from '../../modules/audit';
import { MLRO_PERMISSION } from '../../modules/compliance';
import { viewDocument } from '../../modules/documents';
import type { ObjectStoragePort } from '../../modules/integrations';
import {
  REVIEW_DECISIONS,
  decideReview,
  getReview,
  listReviews,
  reviewDocumentIds,
  type Reviewer,
} from '../../modules/kyc';
import type { SettingsService } from '../../modules/platform-settings';
import type { TenantKeyring } from '../../security';
import { authenticate, requirePermission, type AuthDeps } from '../auth';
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

export interface PlatformKycRouteDeps {
  auth: AuthDeps;
  /** app_platform pool (DATABASE_URL_PLATFORM). */
  db: Kysely<unknown>;
  keyring: TenantKeyring;
  settings: Pick<SettingsService, 'get'>;
  storage: Pick<ObjectStoragePort, 'signedDownloadUrl'>;
  now?: () => Date;
}

const MLRO: Reviewer = { level: 'MLRO' };
const isMlro = requirePermission(MLRO_PERMISSION);
const errors = {
  401: problem('Not signed in'),
  403: problem('Not the MLRO'),
} as const;

const listRoute = createRoute({
  method: 'get',
  path: '/v1/platform/compliance/kyc',
  tags: ['platform'],
  summary: 'Every tenant’s ID checks waiting for a person, oldest first, with their SLA (T4-01)',
  security: [{ bearer: [] }],
  middleware: [isMlro] as const,
  request: {
    query: z.object({
      level: z
        .enum(['FIRST_LINE', 'MLRO'])
        .optional()
        .openapi({ description: 'Only the items of one level (default: all)' }),
      tenantId: z.uuid().optional().openapi({ description: 'Only one tenant’s items' }),
    }),
  },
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
  path: '/v1/platform/compliance/kyc/{id}',
  tags: ['platform'],
  summary: 'One applicant for the MLRO; the view is audited',
  security: [{ bearer: [] }],
  middleware: [isMlro] as const,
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
  path: '/v1/platform/compliance/kyc/{id}/decision',
  tags: ['platform'],
  summary: 'The MLRO approves (any tier), requests information or rejects (T4-01)',
  security: [{ bearer: [] }],
  middleware: [isMlro] as const,
  request: {
    params: idParam,
    body: { content: { 'application/json': { schema: decisionBodySchema } }, required: true },
  },
  responses: {
    200: {
      description: 'The item now',
      content: { 'application/json': { schema: reviewItemSchema } },
    },
    400: problem('VALIDATION_FAILED'),
    ...errors,
    404: problem('Unknown applicant'),
    409: problem('Not waiting for a review any more'),
  },
});

const viewRoute = createRoute({
  method: 'post',
  path: '/v1/platform/compliance/kyc/{id}/documents/{documentId}/view',
  tags: ['platform'],
  summary: 'Open a document image in the watermarked viewer (reason required, access-logged)',
  security: [{ bearer: [] }],
  middleware: [isMlro] as const,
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

const refuseAll: MiddlewareHandler<AppEnv> = async () => {
  throw new AppError('UNAUTHENTICATED');
};

export function registerPlatformKycReviewRoutes(
  app: OpenAPIHono<AppEnv>,
  deps?: PlatformKycRouteDeps,
) {
  const guard = deps ? authenticate(deps.auth) : refuseAll;
  app.use('/v1/platform/compliance/kyc', guard);
  app.use('/v1/platform/compliance/kyc/*', guard);

  type Ctx = Context<AppEnv>;
  const setup = (c: Ctx) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    if (actor.actorType !== 'PLATFORM_STAFF') throw new AppError('FORBIDDEN');
    const rc = c.get('ctx');
    const who = { actorType: 'PLATFORM_STAFF', actorId: actor.accountId } as const;
    return {
      d: deps,
      who,
      /** The MLRO acting on one tenant's applicant (its records carry that tenant). */
      on: (tenantId: string): TenantContext => ({ tenantId, ...who }),
      meta: { requestId: rc.requestId, ip: rc.ip, userAgent: rc.userAgent },
      now: deps.now?.() ?? new Date(),
    };
  };
  const audit = (
    trx: Transaction<unknown>,
    s: ReturnType<typeof setup>,
    action: string,
    targetType: string,
    targetId: string | undefined,
    after?: Record<string, unknown>,
  ) =>
    recordPlatformAudit(trx as Transaction<AuditDb>, s.who, s.meta, {
      action,
      targetType,
      ...(targetId ? { targetId } : {}),
      ...(after ? { after } : {}),
    });

  app.openapi(listRoute, async (c) => {
    const s = setup(c);
    const { level, tenantId } = c.req.valid('query');
    const sla = await slaHoursOf(s.d.settings);
    const data = await withPlatform(s.d.db, s.who, async (trx) => {
      const items = await listReviews(trx, {
        sla,
        now: s.now,
        ...(level ? { level } : {}),
        ...(tenantId ? { tenantId } : {}),
      });
      await audit(trx, s, 'kyc.review.list', 'kyc_applicant', undefined, {
        level: level ?? null,
        tenantId: tenantId ?? null,
        count: items.length,
      });
      return itemsView(trx, (tenantId) => s.d.keyring.forTenant(trx, tenantId), items, MLRO);
    });
    return c.json({ data }, 200);
  });

  app.openapi(detailRoute, async (c) => {
    const s = setup(c);
    const { id } = c.req.valid('param');
    const sla = await slaHoursOf(s.d.settings);
    const detail = await withPlatform(s.d.db, s.who, async (trx) => {
      const item = await getReview(trx, id, { sla, now: s.now });
      if (!item) return null;
      await audit(trx, s, 'kyc.review.view', 'kyc_applicant', id, { tenantId: item.tenantId });
      return detailView(trx, await s.d.keyring.forTenant(trx, item.tenantId), item, MLRO);
    });
    if (!detail) throw new AppError('NOT_FOUND');
    return c.json(detail, 200);
  });

  app.openapi(decisionRoute, async (c) => {
    const s = setup(c);
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    if (!(REVIEW_DECISIONS as readonly string[]).includes(body.decision)) {
      throw new AppError('VALIDATION_FAILED');
    }
    const sla = await slaHoursOf(s.d.settings);
    const view = await withPlatform(s.d.db, s.who, async (trx) => {
      const item = await getReview(trx, id, { sla, now: s.now });
      if (!item) throw new AppError('NOT_FOUND');
      const after = await decideReview(
        trx,
        s.on(item.tenantId),
        s.meta,
        MLRO,
        id,
        body.decision,
        body,
        {
          sla,
          now: s.now,
          stepUp: async () => {},
        },
      );
      const [shown] = await itemsView(
        trx,
        (tenantId) => s.d.keyring.forTenant(trx, tenantId),
        [after],
        MLRO,
      );
      if (!shown) throw new AppError('NOT_FOUND');
      return shown;
    });
    return c.json(view, 200);
  });

  app.openapi(viewRoute, async (c) => {
    const s = setup(c);
    const { id, documentId } = c.req.valid('param');
    const { reason } = c.req.valid('json');
    const sla = await slaHoursOf(s.d.settings);
    const shown = await withPlatform(s.d.db, s.who, async (trx) => {
      const item = await getReview(trx, id, { sla, now: s.now });
      if (!item) return null;
      // Only this applicant's documents: its checks' images and its task uploads (C3-04).
      if (!(await reviewDocumentIds(trx, id)).includes(documentId)) return null;
      const out = await viewDocument(
        trx,
        s.on(item.tenantId),
        s.d.storage,
        documentId,
        reason,
        s.now,
      );
      if (out) {
        await audit(trx, s, 'document.view', 'document', documentId, {
          tenantId: item.tenantId,
          applicantId: id,
          reason,
          watermarkId: out.watermarkId,
        });
      }
      return out;
    });
    if (!shown) throw new AppError('NOT_FOUND');
    return c.json(shown, 200);
  });
}
