// story: C8-02, C8-05, C8-06 · screens W06, M24, M25 · 11 §3 (/customer/cards, /customer/transfers/{id}/payment)
// Server-side calls for the card screens, with the signed-in customer's own token. Card numbers
// never pass through here: the acquirer's hosted fields tokenise them (SAQ A). The mock acquirer's
// hosted fields and 3-D Secure page are reached through /v1/internal/mocks/card/* (dev only; the
// API does not register them in production).
import { z } from 'zod';
import { callApi } from './recipients-source';

export const savedCardSchema = z.object({
  id: z.string(),
  brand: z.string(),
  last4: z.string(),
  expMonth: z.number(),
  expYear: z.number(),
  funding: z.string(),
});
export type SavedCard = z.infer<typeof savedCardSchema>;

export const cardConfigSchema = z.object({
  provider: z.string(),
  publicKey: z.string(),
  environment: z.enum(['SANDBOX', 'LIVE']),
  debitOnly: z.boolean(),
  surcharge: z.literal(false),
});
export type CardConfig = z.infer<typeof cardConfigSchema>;

/** Saved cards; empty when the API is not configured or refuses. */
export async function listSavedCards(): Promise<SavedCard[]> {
  if (!process.env.NEXUS_API_URL) return [];
  const res = await callApi('/v1/customer/cards');
  if (!res.ok) return [];
  return z.object({ data: z.array(savedCardSchema) }).parse(await res.json()).data;
}

/** Hosted fields configuration, or null when cards are not available. */
export async function getCardConfig(): Promise<CardConfig | null> {
  if (!process.env.NEXUS_API_URL) return null;
  const res = await callApi('/v1/customer/cards/config');
  if (!res.ok) return null;
  return cardConfigSchema.parse(await res.json());
}

/** Passes the API's answer straight on (status and RFC 7807 body). */
async function relay(res: Response): Promise<Response> {
  const body = res.status === 204 ? null : await res.text();
  return new Response(body, {
    status: res.status,
    headers: {
      'content-type': res.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
    },
  });
}

export async function deleteSavedCard(id: string): Promise<Response> {
  return relay(await callApi(`/v1/customer/cards/${encodeURIComponent(id)}`, { method: 'DELETE' }));
}

export async function payTransfer(
  id: string,
  body: unknown,
  idempotencyKey: string,
  stepUpToken?: string,
): Promise<Response> {
  return relay(
    await callApi(`/v1/customer/transfers/${encodeURIComponent(id)}/payment`, {
      method: 'POST',
      body,
      idempotencyKey,
      ...(stepUpToken ? { stepUpToken } : {}),
    }),
  );
}

/** The mock acquirer's hosted fields and 3-D Secure page (no customer token: they stand in for the acquirer). */
export async function mockCardCall(path: 'tokens' | 'challenge', body: unknown): Promise<Response> {
  const baseUrl = process.env.NEXUS_API_URL;
  if (!baseUrl)
    return Response.json({ code: 'PROVIDER_UNAVAILABLE', status: 503 }, { status: 503 });
  return relay(
    await fetch(new URL(`/v1/internal/mocks/card/${path}`, baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(12_000),
    }),
  );
}
