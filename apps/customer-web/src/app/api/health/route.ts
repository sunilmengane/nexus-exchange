// story: W1 hello slice (34 row 18) · The customer web app's own health: it is up, and whether it can reach
// the API (GET /health). Used by the e2e smoke test and the uptime monitor; reveals nothing more.
import { fetchApiHealth } from '@nexus/api-contract';

export const dynamic = 'force-dynamic';

export async function GET() {
  const api = await fetchApiHealth(process.env.NEXUS_API_URL ?? 'http://localhost:3002');
  return Response.json(
    { status: 'ok', app: 'customer-web', api },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
