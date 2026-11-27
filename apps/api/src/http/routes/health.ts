// story: P19-02 · 15 §7 (uptime monitor on /health and /health/deep) · 08 §11
// /health says the function is up. /health/deep runs the dependency checks (database, queue age,
// rate freshness as they arrive: P22-02, P22-03, pricing) with a time limit each, and answers 503
// if any fails. Responses name the checks only; why one failed is logged, never returned.
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { AppEnv } from '../context';
import { logUnexpected } from '../problem';

export interface HealthCheck {
  /** Stable, public name, e.g. "database". */
  readonly name: string;
  /** Resolves when healthy; rejects (or overruns the time limit) when not. */
  run(signal: AbortSignal): Promise<void>;
}

export const HEALTH_CHECK_TIMEOUT_MS = 2_000;

const healthSchema = z.object({ status: z.literal('ok') }).openapi('Health');
const deepSchema = z
  .object({
    status: z.enum(['ok', 'fail']),
    checks: z.array(z.object({ name: z.string(), status: z.enum(['ok', 'fail']) })),
  })
  .openapi('DeepHealth');

const healthRoute = createRoute({
  method: 'get',
  path: '/health',
  tags: ['health'],
  summary: 'Liveness: the API is running',
  responses: {
    200: { description: 'Up', content: { 'application/json': { schema: healthSchema } } },
  },
});

const deepRoute = createRoute({
  method: 'get',
  path: '/health/deep',
  tags: ['health'],
  summary: 'Readiness: every dependency check passes within its time limit',
  responses: {
    200: {
      description: 'All checks pass',
      content: { 'application/json': { schema: deepSchema } },
    },
    503: { description: 'A check failed', content: { 'application/json': { schema: deepSchema } } },
  },
});

async function runCheck(check: HealthCheck, timeoutMs: number): Promise<boolean> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`health check timed out after ${timeoutMs} ms`));
    }, timeoutMs);
  });
  try {
    await Promise.race([check.run(controller.signal), timeout]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function registerHealthRoutes(
  app: OpenAPIHono<AppEnv>,
  checks: readonly HealthCheck[],
  timeoutMs = HEALTH_CHECK_TIMEOUT_MS,
) {
  app.openapi(healthRoute, (c) => c.json({ status: 'ok' as const }, 200));

  app.openapi(deepRoute, async (c) => {
    const results = await Promise.all(
      checks.map(async (check) => {
        const ok = await runCheck(check, timeoutMs);
        if (!ok) {
          logUnexpected(c.get('ctx').requestId, new Error(`health check failed: ${check.name}`));
        }
        return { name: check.name, status: ok ? ('ok' as const) : ('fail' as const) };
      }),
    );
    const failed = results.some((r) => r.status === 'fail');
    return failed
      ? c.json({ status: 'fail' as const, checks: results }, 503)
      : c.json({ status: 'ok' as const, checks: results }, 200);
  });
}
