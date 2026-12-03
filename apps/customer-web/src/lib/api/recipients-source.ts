// story: C6-01 · screen W03 · Where the Recipients page gets the customer's recipients. With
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

async function fromApi(baseUrl: string): Promise<Recipient[]> {
  const supabase = await createSupabaseServer();
  // The middleware has already checked this session with Supabase Auth on this request.
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) redirect('/login');
  const res = await fetch(new URL('/v1/customer/recipients', baseUrl), {
    headers: { authorization: `Bearer ${token}` },
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 401) redirect('/login');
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
  return baseUrl ? fromApi(baseUrl) : getCustomerApi().listRecipients();
}
