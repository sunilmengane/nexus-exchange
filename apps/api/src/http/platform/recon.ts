// story: P13-01, P13-02 · screen: S11 (reconciliation breaks) · 11 §3.4 (/recon/breaks,
// POST /recon/imports) · 02 §4.3 · OQ-63, OQ-96 · rules 4, 9, 11, 14
// Platform staff (Client treasury and finance) import the safeguarding bank's statement, see what
// does not match, and post unexplained incoming money to suspense. Platform routes run on the
// app_platform pool (OQ-63); every call needs a platform staff session at AAL2 and its permission.
// Imports and suspense postings are idempotent by design (a statement's content hash and the
// bank's line ids, ledger key UNMATCHED_FUNDS:LINE-{lineId}); the Idempotency-Key store is
// tenant-scoped, so these routes do not take one yet (OQ-96 e).
import { AppError } from '@nexus/core';
import type { Kysely } from '@nexus/db';
import { withPlatform, type PlatformContext } from '@nexus/db/platform';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { MiddlewareHandler } from 'hono';
import type { AccountsPort } from '../../modules/integrations';
import {
  BREAK_ACTIONS,
  BREAK_TYPES,
  OVERRIDE_REASONS,
  fetchStatement,
  findSource,
  importStatement,
  listBreaks,
  postBreakToSuspense,
  type ReconActor,
} from '../../modules/reconciliation';
import { authenticate, requirePermission, type AuthDeps, type Actor } from '../auth';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';

export interface ReconPlatformRouteDeps {
  auth: AuthDeps;
  /** app_platform pool (DATABASE_URL_PLATFORM). */
  platformDb: Kysely<unknown>;
  /** The safeguarding bank feed (mock only so far); without it imports answer 503. */
  accounts?: AccountsPort;
}

const READ = 'platform.treasury.read';
/** The ledger maker role (02 §4.3: Owner, Finance): statement imports (OQ-96 d). */
const IMPORT = 'platform.ledger.adjust.propose';
/** 02 §4.3 (Owner, Finance): posting an unexplained bank credit to suspense (OQ-96 d). */
const POST_SUSPENSE = 'platform.recon.suspense.post';

const money = z.object({
  amountMinor: z.string().regex(/^-?\d+$/),
  currency: z.string().length(3),
});
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const breakSchema = z
  .object({
    id: z.uuid(),
    ref: z.string().openapi({ example: 'BRK-311' }),
    type: z.enum(BREAK_TYPES),
    status: z.enum(['OPEN', 'RESOLVED', 'WRITTEN_OFF']),
    source: z.object({ code: z.string(), provider: z.string() }),
    amount: money.openapi({
      description:
        'Signed: money into the account is positive; for BALANCE_DIFFERENCE, statement less ledger.',
    }),
    valueDate: date,
    openedAt: z.iso.datetime(),
    line: z
      .object({
        id: z.uuid(),
        reference: z.string().nullable(),
        direction: z.enum(['CREDIT', 'DEBIT']),
        valueDate: date,
      })
      .nullable(),
    journal: z.object({ id: z.uuid(), eventType: z.string() }).nullable(),
    suspense: z.object({ journalId: z.uuid() }).nullable(),
    actions: z.array(z.enum(BREAK_ACTIONS)).openapi({
      description:
        'Accepted now (rule 14), to callers with platform.recon.suspense.post, for an open, unmatched incoming line: POST_TO_SUSPENSE when no unmatched ledger entry of the same amount is within the match window and the line is not from a pay-in provider, POST_TO_SUSPENSE_OVERRIDE (post with `override: true` and a reason) when either is so.',
    }),
    overrideReasons: z.array(z.enum(OVERRIDE_REASONS)).openapi({
      description:
        'Why POST_TO_SUSPENSE_OVERRIDE is offered instead of POST_TO_SUSPENSE: UNMATCHED_CANDIDATE (an unmatched ledger entry of the same amount may be this money), PAYIN_PROVIDER (the line comes from a pay-in provider, so it may settle money already in PAYIN_CLEARING, OQ-96 i). Empty otherwise.',
    }),
  })
  .openapi('ReconBreak');

const problem = (description: string) => ({
  description,
  content: { 'application/problem+json': { schema: problemSchema } },
});
const errors = {
  400: problem('Invalid request'),
  401: problem('Not signed in'),
  403: problem('Not allowed'),
} as const;

const listRoute = createRoute({
  method: 'get',
  path: '/v1/platform/recon/breaks',
  tags: ['platform'],
  summary: 'Reconciliation breaks, oldest first (S11, P13-02)',
  security: [{ bearer: [] }],
  middleware: [requirePermission(READ)] as const,
  request: {
    query: z.object({
      status: z.enum(['OPEN', 'RESOLVED', 'WRITTEN_OFF']).default('OPEN'),
      cursor: z
        .string()
        .regex(/^(BRK-)?\d{1,18}$/)
        .optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50),
    }),
  },
  responses: {
    200: {
      description: 'A page of breaks',
      content: {
        'application/json': {
          schema: z
            .object({ data: z.array(breakSchema), nextCursor: z.string().nullable() })
            .openapi('ReconBreakPage'),
        },
      },
    },
    ...errors,
  },
});

const importRoute = createRoute({
  method: 'post',
  path: '/v1/platform/recon/imports',
  tags: ['platform'],
  summary: 'Import and match a statement (P13-01, P13-02)',
  description:
    'Reads the source’s statement for [from, to] (at most 93 days, closed days only: `to` before today in Europe/London, else 400 DAY_NOT_CLOSED) through its feed, stores it and matches it to the ledger. The same content fetched again changes nothing; a later fetch of a closed day with back-valued lines stores only the new lines. A line the bank has changed since it was imported is refused (412) and nothing is stored. Audited.',
  security: [{ bearer: [] }],
  middleware: [requirePermission(IMPORT)] as const,
  request: {
    body: {
      content: {
        'application/json': {
          schema: z.object({
            source: z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/),
            from: date,
            to: date,
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'What the import did',
      content: {
        'application/json': {
          schema: z
            .object({
              statementId: z.uuid(),
              linesAdded: z.number().int(),
              linesKnown: z.number().int(),
              matchedByReference: z.number().int(),
              matchedFuzzy: z.number().int(),
              breaksOpened: z.array(
                z.object({ id: z.uuid(), ref: z.string(), type: z.enum(BREAK_TYPES) }),
              ),
              breaksResolved: z.number().int(),
              balanceDifferenceMinor: z
                .string()
                .regex(/^-?\d+$/)
                .nullable(),
              unexplainedDifferenceMinor: z
                .string()
                .regex(/^-?\d+$/)
                .nullable()
                .openapi({
                  description:
                    'The part of the balance difference no open break explains (OQ-96 g); null without a bank balance.',
                }),
            })
            .openapi('ReconImportResult'),
        },
      },
    },
    ...errors,
    404: problem('Unknown statement source'),
    412: problem('The bank changed a line or balance already imported'),
    503: problem('The source’s feed is not available'),
  },
});

const suspenseRoute = createRoute({
  method: 'post',
  path: '/v1/platform/recon/breaks/{id}/post-to-suspense',
  tags: ['platform'],
  summary: 'Post an unexplained incoming line to suspense (10 §3 P-12)',
  description:
    'Dr SAFEGUARD_BANK / Cr SUSPENSE_UNMATCHED for the line, at its value date; the line is then matched to that journal and the break links it. The break stays open until the money is identified. Posting again returns the same journal. Refused (409 CANDIDATE_EXISTS) while a ledger entry of the same amount within the match window is unmatched, and (409 PAYIN_SETTLEMENT_POSSIBLE) for a line from a pay-in provider, unless `override` is true. The reason is audited.',
  security: [{ bearer: [] }],
  middleware: [requirePermission(POST_SUSPENSE)] as const,
  request: {
    params: z.object({ id: z.uuid() }),
    body: {
      content: {
        'application/json': {
          schema: z.object({
            reason: z.string().trim().min(10).max(500),
            override: z.boolean().default(false).openapi({
              description:
                'Post although an unmatched ledger entry of the same amount, or a pay-in provider settlement, may be this money (POST_TO_SUSPENSE_OVERRIDE). The reason says why it is not; audited with the candidate ids and the provider code, and alerted.',
            }),
          }),
        },
      },
    },
  },
  responses: {
    200: { description: 'The break', content: { 'application/json': { schema: breakSchema } } },
    ...errors,
    404: problem('Unknown break'),
    409: problem(
      'Not an open, unmatched incoming line, or an unmatched ledger entry (CANDIDATE_EXISTS) or a pay-in provider settlement (PAYIN_SETTLEMENT_POSSIBLE) may be this money',
    ),
  },
});

const refuseAll: MiddlewareHandler<AppEnv> = async () => {
  throw new AppError('UNAUTHENTICATED');
};

function platformContextOf(actor: Actor | undefined): PlatformContext {
  if (!actor) throw new AppError('UNAUTHENTICATED');
  if (actor.actorType !== 'PLATFORM_STAFF') throw new AppError('FORBIDDEN');
  return { actorType: 'PLATFORM_STAFF', actorId: actor.accountId };
}

export function registerPlatformReconRoutes(
  app: OpenAPIHono<AppEnv>,
  deps?: ReconPlatformRouteDeps,
) {
  // Only the recon paths (I-5): other platform route groups mount their own authentication.
  app.use('/v1/platform/recon/*', deps ? authenticate(deps.auth) : refuseAll);

  app.openapi(listRoute, async (c) => {
    const actor = c.get('actor');
    const ctx = platformContextOf(actor);
    if (!deps) throw new AppError('UNAUTHENTICATED');
    const { status, cursor, limit } = c.req.valid('query');
    const canPost = actor?.permissions.has(POST_SUSPENSE) ?? false;
    const page = await withPlatform(deps.platformDb, ctx, (trx) =>
      listBreaks(trx, { status, cursor: cursor ?? null, limit, canPost }),
    );
    return c.json(page, 200);
  });

  app.openapi(importRoute, async (c) => {
    const ctx = platformContextOf(c.get('actor'));
    if (!deps) throw new AppError('UNAUTHENTICATED');
    const { source: code, from, to } = c.req.valid('json');
    const actor: ReconActor = { ctx, meta: c.get('ctx') };
    const source = await withPlatform(deps.platformDb, ctx, (trx) => findSource(trx, code));
    if (!source) throw new AppError('NOT_FOUND');
    if (!deps.accounts || deps.accounts.provider !== source.provider) {
      throw new AppError('PROVIDER_UNAVAILABLE');
    }
    // The bank is asked first, outside any database transaction (rule 6).
    const statement = await fetchStatement(deps.accounts, source, from, to);
    const result = await withPlatform(deps.platformDb, ctx, (trx) =>
      importStatement(trx, source, statement, actor),
    );
    return c.json(
      {
        ...result,
        breaksOpened: [...result.breaksOpened],
        balanceDifferenceMinor:
          result.balanceDifferenceMinor === null ? null : result.balanceDifferenceMinor.toString(),
        unexplainedDifferenceMinor:
          result.unexplainedDifferenceMinor === null
            ? null
            : result.unexplainedDifferenceMinor.toString(),
      },
      200,
    );
  });

  app.openapi(suspenseRoute, async (c) => {
    const ctx = platformContextOf(c.get('actor'));
    if (!deps) throw new AppError('UNAUTHENTICATED');
    const { id } = c.req.valid('param');
    const { reason, override } = c.req.valid('json');
    const actor: ReconActor = { ctx, meta: c.get('ctx') };
    const posted = await withPlatform(deps.platformDb, ctx, (trx) =>
      postBreakToSuspense(trx, actor, id, reason, { override }),
    );
    return c.json(posted, 200);
  });
}
