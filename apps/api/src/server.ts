// story: P19-02 · Local development server: `pnpm dev` serves the API on http://localhost:3002
// (customer-web :3000, console :3001). Not used on Vercel.
import { serve } from '@hono/node-server';
import app from './index';

const port = Number(process.env.PORT ?? 3002);

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Nexus API on http://localhost:${info.port} (health: /health, /health/deep)`);
});
