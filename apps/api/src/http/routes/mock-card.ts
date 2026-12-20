// story: C8-02, P11-02 · 12 §6 ("mock state controllable via /v1/internal/mocks/*, Dev/UAT only") ·
// EC-ST-14 · The mock card acquirer's two browser-facing halves, for local development and E2E:
//   POST /v1/internal/mocks/card/tokens     its hosted fields: a TEST card number in, a token out
//   POST /v1/internal/mocks/card/challenge  its 3-D Secure page: pass or fail, then its webhook
// Registered only with the mock card port (CONNECTOR_MODE=mock), which production refuses at boot.
// Plain routes, outside the public contract. The challenge applies the signed event directly, the way the
// webhook consumer does (parse -> intent's tenant -> applyCardEvent), so a local flow completes at
// once without waiting for the worker; a real acquirer's webhooks use the intake (C7-09, OQ-71).
import { AppError } from '@nexus/core';
import { withTenant, type Kysely } from '@nexus/db';
import type { Hono } from 'hono';
import { z } from 'zod';
import {
  MOCK_CARD_PROVIDER,
  mockCardChallengeOutcome,
  mockCardTokenise,
  type CardPort,
} from '../../modules/integrations';
import { applyCardEvent, intentTenant } from '../../modules/payments';
import type { AppEnv } from '../context';

export interface MockCardRouteDeps {
  db: Kysely<unknown>;
  card: CardPort;
  webhookSecret: string;
}

const tokenBody = z.object({
  pan: z.string().max(23),
  expMonth: z.number().int().min(1).max(12),
  expYear: z.number().int().min(2000).max(2100),
  cvc: z.string().max(4),
  cardholderName: z.string().max(80),
});
const challengeBody = z.object({ reference: z.uuid(), passed: z.boolean() });

export function registerMockCardRoutes(app: Hono<AppEnv>, deps: MockCardRouteDeps) {
  if (deps.card.provider !== MOCK_CARD_PROVIDER) return;

  app.post('/v1/internal/mocks/card/tokens', async (c) => {
    const parsed = tokenBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw new AppError('VALIDATION_FAILED');
    try {
      return c.json({ token: mockCardTokenise(parsed.data) }, 200);
    } catch {
      throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'pan', code: 'INVALID' }] });
    }
  });

  app.post('/v1/internal/mocks/card/challenge', async (c) => {
    const parsed = challengeBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw new AppError('VALIDATION_FAILED');
    const hook = mockCardChallengeOutcome(
      deps.webhookSecret,
      parsed.data.reference,
      parsed.data.passed,
    );
    const results: string[] = [];
    for (const event of deps.card.parseWebhook(hook.headers, hook.body)) {
      const tenantId = await deps.db
        .transaction()
        .execute((trx) => intentTenant(trx, event.reference));
      if (!tenantId) throw new AppError('NOT_FOUND');
      const ctx = { tenantId, actorType: 'SYSTEM' as const, actorId: null };
      results.push(
        await withTenant(deps.db, ctx, (trx) =>
          applyCardEvent(trx, ctx, deps.card.provider, event),
        ),
      );
    }
    return c.json({ results }, 200);
  });
}
