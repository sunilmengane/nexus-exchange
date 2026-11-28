// story: P19-02, P22-02, P22-03 · 08 §3 · Entry point for Vercel Node functions (region lhr1;
// the deployment comes with the deploy story). Vercel serves the default-exported Hono app.
// DATABASE_URL (app_user) backs /health/deep and withTenant() routes; DATABASE_URL_PLATFORM
// (app_platform) with JOB_TOKEN_SECRET and CRON_SECRET enables the worker at /internal/jobs/*.
import { createDatabase, databaseHealthCheck } from '@nexus/db';
import { createApp } from './app';
import { assertJobSecrets, consumers } from './worker';

const env = process.env;
const db = env.DATABASE_URL ? createDatabase({ connectionString: env.DATABASE_URL }) : null;
const platformDb = env.DATABASE_URL_PLATFORM
  ? createDatabase<unknown>({
      connectionString: env.DATABASE_URL_PLATFORM,
      applicationName: 'nexus-worker',
    })
  : null;

// Without these (unit tests, contract generation) the routes that need them are simply absent.
const app = createApp({
  healthChecks: db ? [databaseHealthCheck(db)] : [],
  ...(platformDb && env.JOB_TOKEN_SECRET && env.CRON_SECRET
    ? {
        worker: {
          db: platformDb,
          consumers,
          secrets: assertJobSecrets({
            jobTokenSecret: env.JOB_TOKEN_SECRET,
            cronSecret: env.CRON_SECRET,
          }),
        },
      }
    : {}),
});

export default app;
