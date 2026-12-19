// story: P19-03 · 11 §1 (Idempotency-Key) · 08 §5.4 · BR-TR-04 · CLAUDE.md rule 5
// Middleware for POST routes that create or move money. With an Idempotency-Key:
// - first request: the key is claimed, the handler runs, its response is stored;
// - same key, same request again: the stored response is returned (header Idempotent-Replayed);
// - same key, different body / path / actor: 409 IDEMPOTENCY_KEY_REUSED;
// - same key while the first is still running: 409 IDEMPOTENCY_KEY_IN_USE with Retry-After.
// The stored route is the matched pattern (e.g. POST /v1/customer/transfers/:id/payment); the
// request hash takes the concrete path, so a key is never replayed for another record.
import { AppError } from '@nexus/core';
import type { TenantContext } from '@nexus/db';
import { createHash } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { IdempotencyStore } from '../modules/jobs';
import type { AppEnv } from './context';
import { logUnexpected } from './problem';

export const IDEMPOTENCY_HEADER = 'Idempotency-Key';
export const REPLAYED_HEADER = 'Idempotent-Replayed';
const KEY_FORMAT = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * 4xx outcomes that depend on time or on the caller's credentials, not on the request: they are
 * not stored, so a retry with the same key can succeed once the caller has fixed them.
 */
const RETRYABLE_4XX = new Set([401, 403, 408, 409, 429]);

export interface IdempotencyOptions {
  store: IdempotencyStore;
  /** Required on money-moving POSTs (11 §1); optional elsewhere. */
  required: boolean;
  /** The verified tenant and actor of this request; null when there is none (unauthenticated). */
  context: (c: Context<AppEnv>) => TenantContext | null;
}

/** JSON with object keys sorted at every level, so key order never changes the hash. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** SHA-256 of method, route template and the canonical body (raw text when it is not JSON). */
export function requestHash(method: string, route: string, body: string): string {
  let canonical = body;
  if (body.trim() !== '') {
    try {
      canonical = canonicalJson(JSON.parse(body));
    } catch {
      // Not JSON: hash the text as sent; the route's validator will reject it anyway.
    }
  }
  return createHash('sha256').update(`${method}\n${route}\n${canonical}`).digest('hex');
}

export function idempotency({
  store,
  required,
  context,
}: IdempotencyOptions): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const key = c.req.header(IDEMPOTENCY_HEADER);
    if (key === undefined) {
      if (!required) return next();
      throw new AppError('VALIDATION_FAILED', {
        fields: [{ path: IDEMPOTENCY_HEADER, code: 'REQUIRED' }],
      });
    }
    if (!KEY_FORMAT.test(key)) {
      throw new AppError('VALIDATION_FAILED', {
        fields: [{ path: IDEMPOTENCY_HEADER, code: 'INVALID_FORMAT' }],
      });
    }
    const ctx = context(c);
    if (!ctx) throw new AppError('UNAUTHENTICATED');

    const route = `${c.req.method} ${c.req.routePath}`;
    // Hono caches the body, so the route's validator can still read it afterwards. The hash takes
    // the concrete path: a key used for one record is never replayed for another.
    const hash = requestHash(c.req.method, `${c.req.method} ${c.req.path}`, await c.req.text());
    const claim = await store.claim(ctx, { key, route, requestHash: hash });

    switch (claim.kind) {
      case 'mismatch':
        throw new AppError('IDEMPOTENCY_KEY_REUSED');
      case 'in_progress':
        c.header('Retry-After', '1');
        throw new AppError('IDEMPOTENCY_KEY_IN_USE');
      case 'replay':
        c.header(REPLAYED_HEADER, 'true');
        if (claim.body === null) return c.body(null, claim.status as ContentfulStatusCode);
        return c.body(JSON.stringify(claim.body), claim.status as ContentfulStatusCode, {
          'Content-Type': claim.status >= 400 ? 'application/problem+json' : 'application/json',
        });
      case 'claimed':
        break;
    }

    // Errors thrown by the handler are turned into responses by app.onError before next() returns.
    await next();

    const { status } = c.res;
    try {
      if (status >= 500 || RETRYABLE_4XX.has(status)) {
        await store.release(ctx, key);
      } else {
        const text = await c.res.clone().text();
        await store.complete(ctx, key, status, text === '' ? null : (JSON.parse(text) as unknown));
      }
    } catch (error) {
      // The work is done and the client gets its answer; the key stays locked until the lock runs
      // out, so a retry in the meantime is told to wait instead of running the request twice.
      logUnexpected(c.get('ctx').requestId, error);
    }
  };
}
