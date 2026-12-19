// story: P1-03 · 11 §3 (POST /v1/me/step-up/{challengeId}/verify) · 13 §2 · OQ-72, OQ-80 · rule 11
// The second half of a step-up: the person sends the code from their email and gets a token for the
// action the challenge was made for (single use, short life). Customers and tenant staff each answer
// only their own challenges (RLS and the account check: another person's challenge is a plain 404).
// Wrong codes are counted per challenge; after the limit it is dead (429) and the client starts over
// by repeating the action. The code is never logged and never echoed.
import { AppError } from '@nexus/core';
import type { Kysely } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { StepUpService } from '../../modules/identity';
import { authenticate, tenantContextOf, type AuthDeps } from '../auth';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';

export interface StepUpRouteDeps {
  auth: AuthDeps;
  /** app_user pool (DATABASE_URL). */
  db: Kysely<unknown>;
  stepUp: StepUpService;
}

const problem = (description: string) => ({
  description,
  content: { 'application/problem+json': { schema: problemSchema } },
});

const verifyRoute = createRoute({
  method: 'post',
  path: '/v1/me/step-up/{challengeId}/verify',
  tags: ['customer', 'tenant'],
  summary: 'Answer a step-up challenge with the code that was emailed (11 §3)',
  description:
    'Returns a token for the action the challenge was made for. Send it as X-Step-Up-Token when you repeat that request. It works once, for the same person and tenant, and expires after the step-up life setting (security.stepup_ttl_seconds). A wrong code answers 400 with remainingAttempts; after the last one the challenge is dead (429).',
  security: [{ bearer: [] }],
  request: {
    params: z.object({ challengeId: z.uuid() }),
    body: {
      content: { 'application/json': { schema: z.object({ code: z.string().regex(/^\d{6}$/) }) } },
      required: true,
    },
  },
  responses: {
    200: {
      description: 'The code was right',
      content: {
        'application/json': {
          schema: z
            .object({ token: z.string(), expiresAt: z.iso.datetime() })
            .openapi('StepUpToken'),
        },
      },
    },
    400: problem(
      'Invalid request, or a wrong code (remainingAttempts says how many tries are left)',
    ),
    401: problem('Not signed in'),
    403: problem('Not allowed'),
    404: problem('No such challenge for you, or it has expired or was already answered'),
    429: problem('Too many wrong codes: the challenge is dead; repeat the action to get a new one'),
  },
});

export function registerStepUpRoutes(app: OpenAPIHono<AppEnv>, deps?: StepUpRouteDeps) {
  app.use('/v1/me/step-up/*', async (c, next) => {
    if (!deps) throw new AppError('UNAUTHENTICATED');
    return authenticate(deps.auth)(c, next);
  });

  app.openapi(verifyRoute, async (c) => {
    const actor = c.get('actor');
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    const { challengeId } = c.req.valid('param');
    const { code } = c.req.valid('json');
    const outcome = await deps.stepUp.verify(ctx, c.get('ctx'), challengeId, code);
    switch (outcome.kind) {
      case 'ok':
        return c.json({ token: outcome.token, expiresAt: outcome.expiresAt.toISOString() }, 200);
      case 'wrong':
        throw new AppError('VALIDATION_FAILED', {
          fields: [{ path: 'code', code: 'INVALID' }],
          extra: { remainingAttempts: outcome.remaining },
        });
      case 'dead':
        throw new AppError('RATE_LIMITED');
      case 'unknown':
        throw new AppError('NOT_FOUND');
    }
  });
}
