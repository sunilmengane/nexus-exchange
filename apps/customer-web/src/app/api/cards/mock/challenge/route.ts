// story: C8-02 · 12 §6 · The mock acquirer's 3-D Secure page answers here (dev only).
import { mockCardCall } from '../../../../../lib/api/cards-source';

export async function POST(request: Request) {
  return mockCardCall('challenge', await request.json().catch(() => null));
}
