// story: C7-09, C11-04 · screen M19 · 11 §3.2 POST /customer/transfers/{id}/requote, /requote/accept,
// /requote/refund · Server-side calls for the "new rate" screen, with the signed-in customer's own
// token. The offer is today's price for money that already arrived after the rate lock; accepting
// or choosing a refund goes to the API unchanged with the browser's Idempotency-Key (rule 5).
import { z } from 'zod';
import { callApi } from './recipients-source';
import { moneySchema } from './schemas';

const rate = z.string().regex(/^\d+(\.\d+)?$/);

export const requoteOfferSchema = z.object({
  send: moneySchema,
  currentReceive: moneySchema,
  currentRate: rate,
  newReceive: moneySchema,
  newRate: rate,
});
export type RequoteOffer = z.infer<typeof requoteOfferSchema>;

/** null when there is nothing to answer, or the price cannot be worked out right now. */
export async function getRequoteOffer(transferId: string): Promise<RequoteOffer | null> {
  if (!process.env.NEXUS_API_URL) return null;
  const res = await callApi(`/v1/customer/transfers/${encodeURIComponent(transferId)}/requote`, {
    method: 'POST',
  });
  if (!res.ok) return null;
  return requoteOfferSchema.parse(await res.json());
}

/** Passes the API's answer straight on (status and RFC 7807 body). */
export async function answerRequote(
  transferId: string,
  choice: 'accept' | 'refund',
  idempotencyKey: string,
  body?: unknown,
): Promise<Response> {
  const res = await callApi(
    `/v1/customer/transfers/${encodeURIComponent(transferId)}/requote/${choice}`,
    { method: 'POST', idempotencyKey, ...(body === undefined ? {} : { body }) },
  );
  return new Response(res.status === 204 ? null : await res.text(), {
    status: res.status,
    headers: {
      'content-type': res.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
    },
  });
}
