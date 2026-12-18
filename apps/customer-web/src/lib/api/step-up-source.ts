// story: P1-03 · 11 §3 (POST /v1/me/step-up/{challengeId}/verify) · OQ-72 · The customer's code
// check, with their own access token. The answer (token, or the problem with remainingAttempts)
// goes back to the browser as the API gave it. The code is never logged here.
import { callApi } from './recipients-source';

export async function verifyStepUp(challengeId: string, code: string): Promise<Response> {
  const res = await callApi(`/v1/me/step-up/${encodeURIComponent(challengeId)}/verify`, {
    method: 'POST',
    body: { code },
  });
  return new Response(await res.text(), {
    status: res.status,
    headers: {
      'content-type': res.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
    },
  });
}
