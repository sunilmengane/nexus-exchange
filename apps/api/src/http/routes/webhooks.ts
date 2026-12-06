// story: P6-02 · 08 §7.5 · 11 §3.5 (POST /v1/webhooks/{provider}) · BR-PI-05 · rules 5, 9, 11
// Provider webhooks in: verify the signature (the provider's port), store each event once, answer
// 200 fast. Nothing is processed in the request: the worker picks the events up from the outbox.
// Not in the public OpenAPI contract (providers are the callers). Every refusal is a bare status with
// a Problem body that says nothing about why the signature failed.
import { AppError } from '@nexus/core';
import type { Kysely } from '@nexus/db';
import type { Hono } from 'hono';
import { ingestProviderEvents, type WebhookSource } from '../../modules/integrations';
import type { AppEnv } from '../context';

export interface WebhookRouteDeps {
  /** app_platform pool (DATABASE_URL_PLATFORM): provider events are platform data. */
  platformDb: Kysely<unknown>;
  /** The providers whose webhooks we accept, by the name in the path. */
  sources: readonly WebhookSource[];
}

/** Providers send a few KB; anything far bigger is refused before parsing. */
export const MAX_WEBHOOK_BYTES = 256 * 1024;

export function registerWebhookRoutes(app: Hono<AppEnv>, deps?: WebhookRouteDeps) {
  app.post('/v1/webhooks/:provider', async (c) => {
    const source = deps?.sources.find((s) => s.provider === c.req.param('provider'));
    if (!deps || !source) throw new AppError('NOT_FOUND');
    const length = Number(c.req.header('content-length') ?? '0');
    if (length > MAX_WEBHOOK_BYTES) throw new AppError('VALIDATION_FAILED');
    const body = await c.req.text();
    if (body.length > MAX_WEBHOOK_BYTES) throw new AppError('VALIDATION_FAILED');

    const headers: Record<string, string | undefined> = {};
    c.req.raw.headers.forEach((value, name) => {
      headers[name.toLowerCase()] = value;
    });
    let events;
    try {
      events = source.parseWebhook(headers, body);
    } catch {
      // A bad signature, a replay outside the window or a body the adapter cannot read: refused,
      // without saying which (the provider retries; an attacker learns nothing).
      throw new AppError('UNAUTHENTICATED');
    }
    const result = await ingestProviderEvents(deps.platformDb, source.provider, events);
    return c.json({ received: result.stored, duplicates: result.duplicates }, 200);
  });
}
