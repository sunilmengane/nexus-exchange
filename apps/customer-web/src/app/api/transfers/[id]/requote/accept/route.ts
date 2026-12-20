// story: C11-04 · 11 §3.2 POST /customer/transfers/{id}/requote/accept (offered only via the API's
// actions) · rule 5 · the browser's Idempotency-Key goes to the API unchanged.
import { answerRequote } from '../../../../../../lib/api/requote-source';
import { problem } from '../../../../../../lib/api/wire';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const key = request.headers.get('idempotency-key');
  if (!key) return problem(400, 'VALIDATION_FAILED', 'Idempotency-Key required');
  // The amount the customer was shown (BR-TR-12): the API refuses if the rate has fallen below it.
  return answerRequote((await params).id, 'accept', key, await request.json().catch(() => null));
}
