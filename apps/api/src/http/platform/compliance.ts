// story: P8-03 · screen: S10 · 11 §3 (platform: /cases, /cases/{id}/decision) · 02 §4.3 · rules 4,
// 11, 12 · The MLRO's compliance cases: the queue, one case, assigning it, deciding it and
// re-screening a hold that was not fully screened. Only platform.compliance.mlro: cases, their
// reasons and any SAR are never shown to a customer, a tenant or any other staff (OQ-90).
// Every call is audited, a read included (a case is a sensitive read). The audit goes to the
// platform log, not the tenant's (auditCase). Platform pool; AAL2 comes from authenticate().
// OQ-90 (d): no step-up yet, the service is bound to a tenant.
import { AppError } from '@nexus/core';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { Kysely, Transaction } from '@nexus/db';
import { withPlatform } from '@nexus/db/platform';
import type { Context, MiddlewareHandler } from 'hono';
import { recordPlatformAudit, type AuditDb } from '../../modules/audit';
import {
  MLRO_PERMISSION,
  assignCase,
  auditCase,
  getCase,
  listCases,
  type CaseEventRecord,
  type CaseRecord,
} from '../../modules/compliance';
import type { ScreeningPort } from '../../modules/integrations';
import {
  CASE_DECISIONS,
  caseActions,
  decideCase,
  rescreen,
  type CaseActor,
} from '../../modules/transfers';
import type { TenantKeyring } from '../../security';
import { authenticate, requirePermission, type AuthDeps } from '../auth';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';

export interface PlatformRouteDeps {
  auth: AuthDeps;
  /** app_platform pool (DATABASE_URL_PLATFORM). */
  db: Kysely<unknown>;
  /** Re-screening needs the screening port and the tenants' keys; without them it answers 503. */
  rescreen?: { screening: ScreeningPort; keyring: TenantKeyring };
}

const ACTIONS = [...CASE_DECISIONS, 'ASSIGN', 'RESCREEN'] as const;

const caseSchema = z
  .object({
    id: z.uuid(),
    tenantId: z.uuid(),
    transferId: z.uuid(),
    transferRef: z.string(),
    source: z.enum(['SCREENING_HIT', 'RULE_HOLD', 'MANUAL_APPROVAL']),
    status: z.enum([
      'OPEN',
      'IN_REVIEW',
      'INFO_REQUESTED',
      'ESCALATED_TO_MLRO',
      'DECIDED',
      'CLOSED',
    ]),
    level: z.enum(['FIRST_LINE', 'MLRO']),
    assignedTo: z.uuid().nullable(),
    frozen: z.boolean(),
    slaDueAt: z.iso.datetime(),
    slaBreached: z.boolean(),
    decision: z.enum(['CLEARED', 'REJECTED']).nullable(),
    decisionRationale: z.string().nullable(),
    decidedAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
    incomplete: z.boolean().openapi({
      description: 'Someone could not be screened: re-screen before the hold can be released.',
    }),
    actions: z
      .array(z.enum(ACTIONS))
      .openapi({ description: 'What the caller may do now (rule 14).' }),
  })
  .openapi('ComplianceCase');

const detailSchema = caseSchema
  .extend({
    events: z.array(
      z.object({
        id: z.string(),
        type: z.string(),
        body: z.string().nullable(),
        actorType: z.string(),
        actorId: z.uuid().nullable(),
        at: z.iso.datetime(),
      }),
    ),
  })
  .openapi('ComplianceCaseDetail');

const view = (c: CaseRecord) => ({
  id: c.id,
  tenantId: c.tenantId,
  transferId: c.transferId,
  transferRef: c.transferRef,
  source: c.source,
  status: c.status,
  level: c.level,
  assignedTo: c.assignedTo,
  frozen: c.frozen,
  slaDueAt: c.slaDueAt,
  slaBreached: c.slaBreached,
  decision: c.decision,
  decisionRationale: c.decisionRationale,
  decidedAt: c.decidedAt,
  createdAt: c.createdAt,
  incomplete: c.incomplete,
  actions: [...caseActions(c)],
});

const problem = (description: string) => ({
  description,
  content: { 'application/problem+json': { schema: problemSchema } },
});
const errors = {
  400: problem('Invalid request'),
  401: problem('Not signed in'),
  403: problem('Not the MLRO'),
} as const;

const canWork = requirePermission(MLRO_PERMISSION);
const idParam = z.object({ id: z.uuid() });

const listRoute = createRoute({
  method: 'get',
  path: '/v1/platform/compliance/cases',
  tags: ['platform'],
  summary: 'The MLRO’s case queue, every tenant, most overdue first (S10)',
  security: [{ bearer: [] }],
  middleware: [canWork] as const,
  request: {
    query: z.object({ view: z.enum(['OPEN', 'CLOSED', 'ALL']).default('OPEN') }),
  },
  responses: {
    200: {
      description: 'The cases',
      content: { 'application/json': { schema: z.object({ data: z.array(caseSchema) }) } },
    },
    ...errors,
  },
});

const detailRoute = createRoute({
  method: 'get',
  path: '/v1/platform/compliance/cases/{id}',
  tags: ['platform'],
  summary: 'One case with its events; the view is audited',
  security: [{ bearer: [] }],
  middleware: [canWork] as const,
  request: { params: idParam },
  responses: {
    200: { description: 'The case', content: { 'application/json': { schema: detailSchema } } },
    ...errors,
    404: problem('Unknown case'),
  },
});

const assignRoute = createRoute({
  method: 'post',
  path: '/v1/platform/compliance/cases/{id}/assign',
  tags: ['platform'],
  summary: 'Give a case to one MLRO-permitted person (the caller, when none is named)',
  security: [{ bearer: [] }],
  middleware: [canWork] as const,
  request: {
    params: idParam,
    body: {
      content: { 'application/json': { schema: z.object({ assigneeId: z.uuid().optional() }) } },
      required: false,
    },
  },
  responses: {
    200: { description: 'The case', content: { 'application/json': { schema: caseSchema } } },
    ...errors,
    404: problem('Unknown case'),
    409: problem('The case is closed'),
  },
});

const decisionRoute = createRoute({
  method: 'post',
  path: '/v1/platform/compliance/cases/{id}/decision',
  tags: ['platform'],
  summary: 'Decide a case: release, reject, freeze or unfreeze (MLRO only)',
  description:
    'RELEASE sends the transfer on to FX; REJECT rejects it and the refund follows; FREEZE freezes it (no refund while frozen); UNFREEZE releases a frozen one, UNFREEZE_REFUND refunds it. A release needs everyone to have been screened (re-screen first). The reason is kept on the case and in the platform audit log only, never on the transfer. Repeating a decision on a closed case answers 409.',
  security: [{ bearer: [] }],
  middleware: [canWork] as const,
  request: {
    params: idParam,
    body: {
      content: {
        'application/json': {
          schema: z.object({
            decision: z.enum(
              CASE_DECISIONS.filter((d) => d !== 'ESCALATE') as [string, ...string[]],
            ),
            reason: z.string().trim().min(10).max(500),
          }),
        },
      },
    },
  },
  responses: {
    200: { description: 'The case now', content: { 'application/json': { schema: caseSchema } } },
    ...errors,
    404: problem('Unknown case'),
    409: problem('The case is closed or the transfer is not where this decision needs it'),
  },
});

const rescreenRoute = createRoute({
  method: 'post',
  path: '/v1/platform/compliance/cases/{id}/rescreen',
  tags: ['platform'],
  summary: 'Screen again everyone on a hold that was not fully screened (OQ-76)',
  security: [{ bearer: [] }],
  middleware: [canWork] as const,
  request: { params: idParam },
  responses: {
    200: { description: 'The case now', content: { 'application/json': { schema: caseSchema } } },
    ...errors,
    404: problem('Unknown case'),
    409: problem('The case is closed or its transfer is not held'),
    503: problem('Screening is not configured'),
  },
});

const refuseAll: MiddlewareHandler<AppEnv> = async () => {
  throw new AppError('UNAUTHENTICATED');
};

export function registerPlatformComplianceRoutes(
  app: OpenAPIHono<AppEnv>,
  deps?: PlatformRouteDeps,
) {
  // Compliance's own paths only: another platform module (reconciliation) authenticates its own.
  // Cases only: the KYC review routes under /v1/platform/compliance/kyc have their own (T4-01, I-5).
  const guard = deps ? authenticate(deps.auth) : refuseAll;
  app.use('/v1/platform/compliance/cases', guard);
  app.use('/v1/platform/compliance/cases/*', guard);

  type Ctx = Context<AppEnv>;
  /** The caller as a platform actor: only platform staff, never a tenant's. */
  const platformActor = (c: Ctx) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    if (actor.actorType !== 'PLATFORM_STAFF') throw new AppError('FORBIDDEN');
    return { actor, platformDb: deps.db };
  };
  const meta = (c: Ctx) => {
    const rc = c.get('ctx');
    return { requestId: rc.requestId, ip: rc.ip, userAgent: rc.userAgent };
  };

  app.openapi(listRoute, async (c) => {
    const { actor, platformDb } = platformActor(c);
    const { view: which } = c.req.valid('query');
    const cases = await withPlatform(
      platformDb,
      { actorType: 'PLATFORM_STAFF', actorId: actor.accountId },
      async (trx) => {
        const rows = await listCases(trx, which);
        await recordPlatformAudit(
          trx as Transaction<AuditDb>,
          { actorType: 'PLATFORM_STAFF', actorId: actor.accountId },
          meta(c),
          {
            action: 'compliance.case_list',
            targetType: 'compliance_case',
            after: { view: which, count: rows.length },
          },
        );
        return rows;
      },
    );
    return c.json({ data: cases.map(view) }, 200);
  });

  app.openapi(detailRoute, async (c) => {
    const { actor, platformDb } = platformActor(c);
    const { id } = c.req.valid('param');
    const found = await withPlatform(
      platformDb,
      { actorType: 'PLATFORM_STAFF', actorId: actor.accountId },
      async (trx) => {
        const one = await getCase(trx, id);
        if (!one) return null;
        await auditCase(
          trx,
          { tenantId: one.case.tenantId, actorType: 'PLATFORM_STAFF', actorId: actor.accountId },
          { action: 'compliance.case_view', caseId: id },
        );
        return one;
      },
    );
    if (!found) throw new AppError('NOT_FOUND');
    return c.json({ ...view(found.case), events: found.events satisfies CaseEventRecord[] }, 200);
  });

  /** Runs one write on a case as the MLRO and returns the case as it is afterwards. */
  const write = async (
    c: Ctx,
    id: string,
    work: (trx: Transaction<unknown>, who: CaseActor) => Promise<CaseRecord>,
  ) => {
    const { actor, platformDb } = platformActor(c);
    const record = await withPlatform(
      platformDb,
      { actorType: 'PLATFORM_STAFF', actorId: actor.accountId },
      async (trx) => {
        const one = await getCase(trx, id);
        if (!one) throw new AppError('NOT_FOUND');
        return work(trx, {
          tenantId: one.case.tenantId,
          actorType: 'PLATFORM_STAFF',
          actorId: actor.accountId,
          permissions: actor.permissions,
        });
      },
    );
    return record;
  };

  app.openapi(assignRoute, async (c) => {
    const { id } = c.req.valid('param');
    const body = c.req.valid('json') as { assigneeId?: string } | undefined;
    const record = await write(c, id, (trx, who) =>
      assignCase(trx, who, id, body?.assigneeId ?? who.actorId ?? ''),
    );
    return c.json(view(record), 200);
  });

  app.openapi(decisionRoute, async (c) => {
    const { id } = c.req.valid('param');
    const { decision, reason } = c.req.valid('json');
    const record = await write(c, id, (trx, who) =>
      decideCase(trx, who, id, decision as (typeof CASE_DECISIONS)[number], reason),
    );
    return c.json(view(record), 200);
  });

  app.openapi(rescreenRoute, async (c) => {
    const { id } = c.req.valid('param');
    const { actor, platformDb } = platformActor(c);
    if (!deps?.rescreen) throw new AppError('PROVIDER_UNAVAILABLE');
    const { screening, keyring } = deps.rescreen;
    const who = { actorType: 'PLATFORM_STAFF', actorId: actor.accountId } as const;
    const one = await withPlatform(platformDb, who, (trx) => getCase(trx, id));
    if (!one) throw new AppError('NOT_FOUND');
    await rescreen(
      {
        screening,
        keys: (trx, tenantId) => keyring.forTenant(trx, tenantId),
        transaction: (fn) => withPlatform(platformDb, who, fn),
      },
      { tenantId: one.case.tenantId, ...who, permissions: actor.permissions },
      one.case.transferId,
    );
    const after = await withPlatform(platformDb, who, (trx) => getCase(trx, id));
    if (!after) throw new AppError('NOT_FOUND');
    return c.json(view(after.case), 200);
  });
}
