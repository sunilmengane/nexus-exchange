// story: P9-01 · 12 §6 ("mock state controllable via /v1/internal/mocks/*, Dev/UAT only") · EC-ST-14
// The mock ID provider finishing its checks, for local development and E2E:
//   POST /v1/internal/mocks/kyc/complete  { providerApplicantId, externalRef, attempt?, delivery? }
//                                         | { token }
// It sends the provider's signed webhook through our own intake: the signature is verified by the
// port, the event stored once and announced (rule 5), and the worker applies it, exactly as a real
// provider's webhook. Registered only with the mock KYC port (CONNECTOR_MODE=mock), which production
// refuses at boot. Plain route, outside the public contract.
import { AppError } from '@nexus/core';
import type { Kysely } from '@nexus/db';
import type { Hono } from 'hono';
import { z } from 'zod';
import { ingestProviderEvents, type MockKycPort } from '../../modules/integrations';
import { kycWebhookSource, mockCompletionTarget } from '../../modules/kyc';
import type { AppEnv } from '../context';

export interface MockKycRouteDeps {
  /** app_platform pool: provider events are platform data. */
  platformDb: Kysely<unknown>;
  kyc: MockKycPort;
}

const completeBody = z.union([
  z.object({
    providerApplicantId: z.string().min(1).max(200),
    externalRef: z.string().min(1).max(100),
    attempt: z
      .string()
      .regex(/^[0-9]{1,4}$/)
      .optional(),
    // A resend of the same review as a new provider event.
    delivery: z
      .string()
      .regex(/^[0-9]{1,4}$/)
      .optional(),
  }),
  // C3-01: the website's mock SDK page, which holds only the SDK token it was given.
  z.object({ token: z.string().min(1).max(2000) }),
]);

export function registerMockKycRoutes(app: Hono<AppEnv>, deps: MockKycRouteDeps) {
  const source = kycWebhookSource(deps.kyc);
  app.post('/v1/internal/mocks/kyc/complete', async (c) => {
    const parsed = completeBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw new AppError('VALIDATION_FAILED');
    let target: {
      providerApplicantId: string;
      externalRef: string;
      attempt?: string | undefined;
      delivery?: string | undefined;
    };
    if ('token' in parsed.data) {
      const providerApplicantId = deps.kyc.applicantOfSdkToken(parsed.data.token);
      if (!providerApplicantId) throw new AppError('NOT_FOUND');
      // A read on the app_platform pool (its policies see every tenant's applicants).
      const found = await deps.platformDb
        .transaction()
        .execute((trx) => mockCompletionTarget(trx, providerApplicantId));
      if (!found) throw new AppError('NOT_FOUND');
      target = { providerApplicantId, ...found };
    } else {
      target = parsed.data;
    }
    let hook;
    try {
      hook = deps.kyc.complete(
        target.providerApplicantId,
        target.externalRef,
        target.attempt,
        target.delivery,
      );
    } catch {
      throw new AppError('NOT_FOUND');
    }
    const result = await ingestProviderEvents(
      deps.platformDb,
      source.provider,
      source.parseWebhook(hook.headers, hook.body),
    );
    return c.json({ received: result.stored, duplicates: result.duplicates }, 200);
  });
}
