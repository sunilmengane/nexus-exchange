// story: P19-02, P22-02 · 08 §3 · Entry point for Vercel Node functions (region lhr1; vercel.json and
// the deployment come with the deploy story). Vercel serves the default-exported Hono app.
// The app_user pool (DATABASE_URL, through the transaction pooler) backs /health/deep now and
// withTenant() for every tenant route as they arrive.
import { createDatabase, databaseHealthCheck } from '@nexus/db';
import { createApp } from './app';

const databaseUrl = process.env.DATABASE_URL;
const db = databaseUrl ? createDatabase({ connectionString: databaseUrl }) : null;

// Without DATABASE_URL (unit tests, contract generation) there is no database check to run.
const app = createApp({ healthChecks: db ? [databaseHealthCheck(db)] : [] });

export default app;
