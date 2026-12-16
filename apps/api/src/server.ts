// story: P19-02 · Local development server: `pnpm dev` serves the API on http://localhost:3002
// (customer-web :3000, console :3001). Not used on Vercel.
import { serve } from '@hono/node-server';
import app from './index';
import { startLocalDrain } from './worker/local-drain';

const port = Number(process.env.PORT ?? 3002);

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Nexus API on http://localhost:${info.port} (health: /health, /health/deep)`);
});

// P22-03: calls the drain endpoint the way Vercel Cron does, so queued work also runs when the
// database poke does not arrive. Mock mode only.
const cronSecret = process.env.CRON_SECRET;
if (cronSecret) {
  startLocalDrain({
    env: process.env.CONNECTOR_MODE ?? '',
    intervalMs: 5000,
    run: async () => {
      const response = await app.request('/internal/jobs/drain', {
        headers: { authorization: `Bearer ${cronSecret}` },
      });
      if (!response.ok) throw new Error(`drain answered ${response.status}`);
    },
  });
}
