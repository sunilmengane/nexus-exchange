// story: C8-02 · 12 §6 · The mock acquirer's hosted fields (dev only). A real acquirer's fields post
// the card number to the acquirer from its own iframe; nothing like this exists in production.
import { mockCardCall } from '../../../../../lib/api/cards-source';

export async function POST(request: Request) {
  return mockCardCall('tokens', await request.json().catch(() => null));
}
