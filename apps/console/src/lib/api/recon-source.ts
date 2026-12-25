// story: P13-02 · screen: S11 reconciliation breaks · Where the super admin's reconciliation list
// and its Post to suspense action come from. With NEXUS_API_URL set it is the real API
// (/v1/platform/recon/*), called from the server with the signed-in person's own access token (the
// API decides what they may see and do). Without it, sample breaks are shown and nothing can be
// posted. Server-only.
import { isCurrencyCode, type CurrencyCode } from '@nexus/core';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { accessToken } from './transfers-source';

const money = z.object({
  amountMinor: z.string().regex(/^-?\d+$/),
  currency: z
    .string()
    .refine(isCurrencyCode, 'unsupported currency')
    .transform((c) => c as CurrencyCode),
});

export const reconBreakSchema = z.object({
  id: z.uuid(),
  ref: z.string(),
  type: z.enum(['UNMATCHED_LINE', 'UNMATCHED_LEDGER', 'BALANCE_DIFFERENCE']),
  status: z.enum(['OPEN', 'RESOLVED', 'WRITTEN_OFF']),
  source: z.object({ code: z.string(), provider: z.string() }),
  amount: money,
  valueDate: z.string(),
  openedAt: z.string(),
  line: z
    .object({
      id: z.uuid(),
      reference: z.string().nullable(),
      direction: z.enum(['CREDIT', 'DEBIT']),
      valueDate: z.string(),
    })
    .nullable(),
  journal: z.object({ id: z.uuid(), eventType: z.string() }).nullable(),
  suspense: z.object({ journalId: z.uuid() }).nullable(),
  // Unknown actions are dropped, never rendered (rule 14).
  actions: z
    .array(z.string())
    .transform((a) =>
      a.filter(
        (x): x is 'POST_TO_SUSPENSE' | 'POST_TO_SUSPENSE_OVERRIDE' =>
          x === 'POST_TO_SUSPENSE' || x === 'POST_TO_SUSPENSE_OVERRIDE',
      ),
    ),
  // Why only the override is offered (I3, I-4); unknown reasons are dropped.
  overrideReasons: z
    .array(z.string())
    .default([])
    .transform((a) =>
      a.filter(
        (x): x is 'UNMATCHED_CANDIDATE' | 'PAYIN_PROVIDER' =>
          x === 'UNMATCHED_CANDIDATE' || x === 'PAYIN_PROVIDER',
      ),
    ),
});
export type ReconBreak = z.infer<typeof reconBreakSchema>;

const pageSchema = z.object({ data: z.array(reconBreakSchema), nextCursor: z.string().nullable() });

export type PostOutcome =
  | { ok: true }
  | {
      ok: false;
      error: 'reason' | 'notAllowed' | 'notPostable' | 'candidate' | 'payInProvider' | 'generic';
    };

export interface ReconSource {
  /** Open breaks, oldest first. Null when the signed-in person may not see them (403). */
  listOpen(
    cursor: string | null,
  ): Promise<{ data: ReconBreak[]; nextCursor: string | null } | null>;
  /** `override`: post although an unmatched ledger entry may be this money (I-B, reasoned). */
  postToSuspense(breakId: string, reason: string, override: boolean): Promise<PostOutcome>;
}

function httpSource(baseUrl: string): ReconSource {
  const request = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(new URL(path, baseUrl), {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${await accessToken()}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401) redirect('/login');
    return res;
  };
  return {
    listOpen: async (cursor) => {
      const query = new URLSearchParams({ status: 'OPEN', limit: '50' });
      if (cursor) query.set('cursor', cursor);
      const res = await request(`/v1/platform/recon/breaks?${query}`);
      if (res.status === 403) return null;
      if (!res.ok) throw new Error(`API /v1/platform/recon/breaks answered ${res.status}`);
      return pageSchema.parse(await res.json());
    },
    postToSuspense: async (breakId, reason, override) => {
      const res = await request(
        `/v1/platform/recon/breaks/${encodeURIComponent(breakId)}/post-to-suspense`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(override ? { reason, override: true } : { reason }),
        },
      );
      if (res.ok) return { ok: true };
      if (res.status === 400) return { ok: false, error: 'reason' };
      if (res.status === 403) return { ok: false, error: 'notAllowed' };
      if (res.status === 409) {
        // I3: an unmatched ledger entry of the same amount may be this money.
        const problem = (await res.json().catch(() => null)) as { code?: string } | null;
        if (problem?.code === 'CANDIDATE_EXISTS') return { ok: false, error: 'candidate' };
        // I-4: the line may settle money the ledger already holds in PAYIN_CLEARING.
        if (problem?.code === 'PAYIN_SETTLEMENT_POSSIBLE') {
          return { ok: false, error: 'payInProvider' };
        }
        return { ok: false, error: 'notPostable' };
      }
      if (res.status === 404) return { ok: false, error: 'notPostable' };
      return { ok: false, error: 'generic' };
    },
  };
}

/** Sample breaks shaped like the S11 mockup (fake data; nothing here is posted anywhere). */
export function sampleBreaks(now: Date = new Date()): ReconBreak[] {
  const day = (n: number) => new Date(now.getTime() - n * 86_400_000);
  const date = (n: number) => day(n).toISOString().slice(0, 10);
  return [
    {
      id: '5a000000-0000-4000-8000-000000000311',
      ref: 'BRK-311',
      type: 'UNMATCHED_LINE',
      status: 'OPEN',
      source: { code: 'MOCK_SAFEGUARD_GBP', provider: 'mock-bank' },
      amount: { amountMinor: '30240', currency: 'GBP' },
      valueDate: date(1),
      openedAt: day(1).toISOString(),
      line: {
        id: '5a000000-0000-4000-8000-0000000003a1',
        reference: 'PAYMENT 7731',
        direction: 'CREDIT',
        valueDate: date(1),
      },
      journal: null,
      suspense: null,
      actions: [],
      overrideReasons: [],
    },
    {
      id: '5a000000-0000-4000-8000-000000000312',
      ref: 'BRK-312',
      type: 'UNMATCHED_LEDGER',
      status: 'OPEN',
      source: { code: 'MOCK_SAFEGUARD_GBP', provider: 'mock-bank' },
      amount: { amountMinor: '8000', currency: 'GBP' },
      valueDate: date(2),
      openedAt: day(2).toISOString(),
      line: null,
      journal: { id: '5a000000-0000-4000-8000-0000000003b2', eventType: 'PAYIN_SETTLED' },
      suspense: null,
      actions: [],
      overrideReasons: [],
    },
    {
      id: '5a000000-0000-4000-8000-000000000313',
      ref: 'BRK-313',
      type: 'BALANCE_DIFFERENCE',
      status: 'OPEN',
      source: { code: 'MOCK_SAFEGUARD_GBP', provider: 'mock-bank' },
      amount: { amountMinor: '-15000', currency: 'GBP' },
      valueDate: date(3),
      openedAt: day(3).toISOString(),
      line: null,
      journal: null,
      suspense: null,
      actions: [],
      overrideReasons: [],
    },
  ];
}

function sampleSource(): ReconSource {
  return {
    listOpen: async () => ({ data: sampleBreaks(), nextCursor: null }),
    postToSuspense: async () => ({ ok: false, error: 'notAllowed' }),
  };
}

export function reconSource(): ReconSource {
  const baseUrl = process.env.NEXUS_API_URL;
  return baseUrl ? httpSource(baseUrl) : sampleSource();
}
