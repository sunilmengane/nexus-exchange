// story: P22-03-T2/T3 · 11 (`/internal/jobs/*`: job token only, not in the public OpenAPI) ·
// 13 §2 · G-VC-10 · POST /internal/jobs/drain is called by the database poke (pg_net) and
// GET /internal/jobs/drain by Vercel Cron every minute (safety net, EC-RT-02). Both need the
// job token or CRON_SECRET; the work itself is drain().
import { AppError } from '@nexus/core';
import type { Kysely, Transaction } from '@nexus/db';
import { withPlatform } from '@nexus/db/platform';
import type { Context, Hono } from 'hono';
import type { AppEnv } from '../http/context';
import { openMissingCases, replayDeadScreenings } from '../modules/transfers';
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
    // OQ-75: a screening that was dead-lettered earlier is put back once, when its wait is over.
    // P8-03 (I-4): a hold that has no case gets one. Both at most once a minute (M-5), whichever
    // instance drains. A failure here must not fail the drain: the sweep runs again on the next one.
    const sweepDeps = {
      transaction: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) =>
        withPlatform(deps.db, { actorType: 'SYSTEM', actorId: null }, fn),
      minIntervalSeconds: 60,
    };
    const failed = (msg: string) => (error: unknown) => {
      console.error(
        JSON.stringify({
          level: 'error',
          msg,
          name: error instanceof Error ? error.name : typeof error,
        }),
      );
      return 0;
    };
    const replayed = await replayDeadScreenings(sweepDeps).catch(
      failed('dead-letter replay failed'),
    );
    const casesOpened = await openMissingCases(sweepDeps).catch(failed('hold check failed'));
    return c.json({ caller, ...result, replayedScreenings: replayed, casesOpened }, 200);
  };
  app.post('/internal/jobs/drain', run);
  app.get('/internal/jobs/drain', run);
}
