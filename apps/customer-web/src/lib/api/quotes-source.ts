// story: P5-02, C7-07 · screens W01, W02 · 11 §3.2 POST /customer/quotes/indicative · Where the calculators get
// their live price. With NEXUS_API_URL set it is the real API, called from the server with the
// signed-in customer's own access token (the API prices from the tenant's configuration and the rate
// port). Without it (local work without the API, unit tests) the sample mock is used.
// Home and Send money both use it: a transfer can only lock a quote the same service issued.
import type { CurrencyCode, Money } from '@nexus/core';
import { createSupabaseServer } from '@nexus/web-auth/server';
import { getCustomerApi } from './customer-api';
import { quoteSchema, type Quote } from './schemas';
import { moneyToWire } from './wire';

/** The API refused the quote (11 §4 problem code), e.g. AMOUNT_BELOW_MIN or RATES_UNAVAILABLE. */
export class QuoteProblem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`quote refused: ${code}`);
    this.name = 'QuoteProblem';
  }
}

async function fromApi(baseUrl: string, send: Money, to: CurrencyCode): Promise<Quote> {
  const supabase = await createSupabaseServer();
  // The middleware has already checked this session with Supabase Auth on this request.
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new QuoteProblem(401, 'UNAUTHENTICATED');
  const res = await fetch(new URL('/v1/customer/quotes/indicative', baseUrl), {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ send: moneyToWire(send), to }),
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const problem = (await res.json().catch(() => ({}))) as { code?: string };
    throw new QuoteProblem(res.status, problem.code ?? 'UNAVAILABLE');
  }
  return quoteSchema.parse(await res.json());
}

export function indicativeQuote(send: Money, to: CurrencyCode): Promise<Quote> {
  const baseUrl = process.env.NEXUS_API_URL;
  return baseUrl
    ? fromApi(baseUrl, send, to)
    : getCustomerApi().createIndicativeQuote({ send, to: 'NGN' });
}
