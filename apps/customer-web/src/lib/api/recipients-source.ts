// story: C6-01, C6-02 · screens W03, M10 · The customer's recipients through the API. With
// NEXUS_API_URL set (always, once deployed) it is the real API, called from the server with the
// signed-in customer's own access token: the API decides what they may see (RLS: their own
// recipients only). Without it (local work without the API, unit tests) the sample mock is used.
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { createSupabaseServer } from '@nexus/web-auth/server';
import { getCustomerApi } from './customer-api';
import { RELATIONSHIPS, type Recipient } from './schemas';

const apiRecipientSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  country: z.string().length(2),
  bankName: z.string().min(1).nullable(),
  accountLast4: z
    .string()
    .regex(/^\d{4}$/)
    .nullable(),
  relationship: z.enum(RELATIONSHIPS),
  customerStatus: z.object({
    label: z.string(),
    tone: z.enum(['success', 'info', 'danger', 'warning', 'neutral']),
    canSend: z.boolean(),
  }),
});
const listSchema = z.object({ data: z.array(apiRecipientSchema) });

/** The signed-in customer's access token (the middleware has already checked the session). */
async function accessToken(): Promise<string | null> {
  const supabase = await createSupabaseServer();
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

/** A call to the API as the signed-in customer; null token means signed out. */
export async function callApi(
  path: string,
  init: {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    body?: unknown;
    idempotencyKey?: string;
    /** P1-03: the token from a completed step-up, for a 🔐 call. */
    stepUpToken?: string;
  } = {},
): Promise<Response> {
  const baseUrl = process.env.NEXUS_API_URL;
  if (!baseUrl) {
    return Response.json(
      { code: 'PROVIDER_UNAVAILABLE', status: 503, title: 'API not configured' },
      { status: 503 },
    );
  }
  const token = await accessToken();
  if (!token) return Response.json({ code: 'UNAUTHENTICATED', status: 401 }, { status: 401 });
  return fetch(new URL(path, baseUrl), {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${token}`,
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(init.idempotencyKey ? { 'idempotency-key': init.idempotencyKey } : {}),
      ...(init.stepUpToken ? { 'x-step-up-token': init.stepUpToken } : {}),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    cache: 'no-store',
    // The name enquiry waits on the bank (11 §3: up to 8 s), so a little longer than that.
    signal: AbortSignal.timeout(12_000),
  });
}

const banksSchema = z.object({ data: z.array(z.object({ code: z.string(), name: z.string() })) });
export type Bank = z.infer<typeof banksSchema>['data'][number];

/** M10 bank picker; empty when the API is not configured. */
export async function listBanks(): Promise<Bank[]> {
  if (!process.env.NEXUS_API_URL) return [];
  const res = await callApi('/v1/customer/banks?country=NG');
  if (res.status === 401) redirect('/login?ended=1');
  if (!res.ok) throw new Error(`API /v1/customer/banks answered ${res.status}`);
  return banksSchema.parse(await res.json()).data;
}

async function fromApi(): Promise<Recipient[]> {
  const res = await callApi('/v1/customer/recipients');
  if (res.status === 401) redirect('/login?ended=1');
  if (!res.ok) throw new Error(`API /v1/customer/recipients answered ${res.status}`);
  // Bank recipients only: the only payout method at launch (BR-RC-08), the only one W03 shows.
  return listSchema
    .parse(await res.json())
    .data.flatMap((r) =>
      r.bankName && r.accountLast4
        ? [{ ...r, bankName: r.bankName, accountLast4: r.accountLast4 }]
        : [],
    );
}

export function listRecipients(): Promise<Recipient[]> {
  const baseUrl = process.env.NEXUS_API_URL;
  return baseUrl ? fromApi() : getCustomerApi().listRecipients();
}
