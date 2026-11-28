// story: P22-03-T2/T3 · 11 (`/internal/jobs/*`: job token only, not in the public OpenAPI) ·
// 13 §2 · G-VC-10 · POST /internal/jobs/drain is called by the database poke (pg_net) and
// GET /internal/jobs/drain by Vercel Cron every minute (safety net, EC-RT-02). Both need the
// job token or CRON_SECRET; the work itself is drain().
import { AppError } from '@nexus/core';
import type { Kysely } from '@nexus/db';
import type { Context, Hono } from 'hono';
import type { AppEnv } from '../http/context';
import { drain, type Consumer, type DrainOptions } from './drain';
import { verifyJobAuthorization, type JobAuthSecrets } from './job-token';

export interface WorkerDeps {
  /** app_platform pool (DATABASE_URL_PLATFORM): jobs is a platform module (OQ-63). */
  db: Kysely<unknown>;
  consumers: readonly Consumer[];
  secrets: JobAuthSecrets;
  drainOptions?: Omit<DrainOptions, 'consumers'>;
}

export function registerJobRoutes(app: Hono<AppEnv>, deps: WorkerDeps) {
  const run = async (c: Context<AppEnv>) => {
    const caller = verifyJobAuthorization(
      c.req.header('authorization'),
      deps.secrets,
      Math.floor(Date.now() / 1000),
    );
    if (!caller) throw new AppError('UNAUTHENTICATED');
    const result = await drain(deps.db, { ...deps.drainOptions, consumers: deps.consumers });
    return c.json({ caller, ...result }, 200);
  };
  app.post('/internal/jobs/drain', run);
  app.get('/internal/jobs/drain', run);
}
