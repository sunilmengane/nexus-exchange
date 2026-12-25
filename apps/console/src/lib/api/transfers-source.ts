// story: T3-01, T3-02, T3-03 · screen T02 · Where the transactions list, the transfer panel and the
// Release action come from. With NEXUS_API_URL set it is the real API, called from the server with the
// signed-in staff member's own access token (the API decides what they may see and do). Without it
// (local work without the API, unit tests) the sample mock is used and nothing can be released.
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { createSupabaseServer } from '@nexus/web-auth/server';
import { challengeOf, stepUpResultOf, type StepUpResult } from '@nexus/web-auth/step-up-result';
import {
  pageSchema,
  tenantTransferDetailSchema,
  tenantTransferSchema,
  type Page,
  type TenantTransfer,
  type TenantTransferDetail,
} from './schemas';
import { getTenantApi, type TransferFilter } from './tenant-api';

export type ReleaseOutcome =
  | { ok: true }
  | { ok: false; error: 'reason' | 'notFirstLine' | 'notAllowed' | 'notReleasable' | 'generic' }
  /** 🔐 (OQ-80): a code was emailed to the staff member; answer it, then release again with the token. */
  | { ok: false; error: 'stepUp'; challengeId: string };

export type EscalateOutcome =
  | { ok: true }
  | { ok: false; error: 'reason' | 'notFirstLine' | 'notAllowed' | 'notAvailable' | 'generic' };

export type RefundOutcome =
  | { ok: true }
  | { ok: false; error: 'reason' | 'notAllowed' | 'notRefundable' | 'generic' }
  | { ok: false; error: 'stepUp'; challengeId: string };

/** P4-04: the Ops actions on a payout or a currency purchase, as the API's path names them. */
export type PayoutActionPath = 'retry-payout' | 'rebook-fx' | 'payout-not-found';

export type PayoutActionOutcome =
  | { ok: true }
  | { ok: false; error: 'reason' | 'notAllowed' | 'notPossible' | 'generic' }
  | { ok: false; error: 'stepUp'; challengeId: string };

export interface TransfersSource {
  list(params: {
    filter: TransferFilter;
    q: string;
    cursor: string | null;
    limit: number;
    customerId?: string;
    /** A re-read by the open panel's refresh, not a new look (OQ-81): the API may skip a repeat audit. */
    background?: boolean;
  }): Promise<Page<TenantTransfer>>;
  /** Chip counts for a search; a count at `cap` means "cap or more". One call, not audited. */
  counts(q: string): Promise<{ counts: Record<TransferFilter, number>; cap: number }>;
  /** Null when unknown or another tenant's (404). */
  get(id: string, options?: { background?: boolean }): Promise<TenantTransferDetail | null>;
  release(
    id: string,
    reason: string,
    idempotencyKey: string,
    stepUpToken?: string,
  ): Promise<ReleaseOutcome>;
  /** Hands the review of a hold on (P8-03); not 🔐. */
  escalate(id: string, reason: string, idempotencyKey: string): Promise<EscalateOutcome>;
  /** A full refund of the transfer (T3-05); 🔐 like a release. */
  refund(
    id: string,
    reason: string,
    idempotencyKey: string,
    stepUpToken?: string,
  ): Promise<RefundOutcome>;
  /** P4-04: retry a payout, re-book the currency, or ask a second person about a lost payout; 🔐. */
  payoutAction(
    id: string,
    action: PayoutActionPath,
    reason: string,
    idempotencyKey: string,
    stepUpToken?: string,
  ): Promise<PayoutActionOutcome>;
  /** Checks the emailed step-up code (POST /v1/me/step-up/{id}/verify). */
  verifyStepUp(challengeId: string, code: string): Promise<StepUpResult>;
}

export async function accessToken(): Promise<string> {
  const supabase = await createSupabaseServer();
  // The middleware has already checked this session with Supabase Auth on this request.
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) redirect('/login');
  return token;
}

/** Marks a re-read by the panel's auto-refresh; the API audits the first look and skips repeats within a minute. */
const BACKGROUND_HEADER = 'x-background-refresh';

function httpSource(baseUrl: string): TransfersSource {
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
    list: async ({ filter, q, cursor, limit, customerId, background }) => {
      const query = new URLSearchParams({ filter, q, limit: String(limit) });
      if (cursor) query.set('cursor', cursor);
      if (customerId) query.set('customerId', customerId);
      const res = await request(`/v1/tenant/transfers?${query}`, {
        headers: background ? { [BACKGROUND_HEADER]: '1' } : {},
      });
      if (!res.ok) throw new Error(`API /v1/tenant/transfers answered ${res.status}`);
      return pageSchema(tenantTransferSchema).parse(await res.json());
    },
    counts: async (q) => {
      const res = await request(`/v1/tenant/transfers/counts?${new URLSearchParams({ q })}`);
      if (!res.ok) throw new Error(`API /v1/tenant/transfers/counts answered ${res.status}`);
      return countsSchema.parse(await res.json());
    },
    get: async (id, options) => {
      const res = await request(`/v1/tenant/transfers/${encodeURIComponent(id)}`, {
        headers: options?.background ? { [BACKGROUND_HEADER]: '1' } : {},
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`API /v1/tenant/transfers/{id} answered ${res.status}`);
      return tenantTransferDetailSchema.parse(await res.json());
    },
    release: async (id, reason, idempotencyKey, stepUpToken) => {
      const res = await request(`/v1/tenant/transfers/${encodeURIComponent(id)}/release`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': idempotencyKey,
          ...(stepUpToken ? { 'x-step-up-token': stepUpToken } : {}),
        },
        body: JSON.stringify({ reason }),
      });
      if (res.ok) return { ok: true };
      const problem: unknown = await res.json().catch(() => null);
      const challengeId = challengeOf(res.status, problem);
      if (challengeId) return { ok: false, error: 'stepUp', challengeId };
      const code = z.object({ code: z.string() }).safeParse(problem);
      const name = code.success ? code.data.code : '';
      if (res.status === 400) return { ok: false, error: 'reason' };
      if (name === 'FEATURE_NOT_ENABLED') return { ok: false, error: 'notFirstLine' };
      if (res.status === 403) return { ok: false, error: 'notAllowed' };
      if (res.status === 404 || res.status === 409) return { ok: false, error: 'notReleasable' };
      return { ok: false, error: 'generic' };
    },
    escalate: async (id, reason, idempotencyKey) => {
      const res = await request(`/v1/tenant/transfers/${encodeURIComponent(id)}/actions/escalate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
        body: JSON.stringify({ reason }),
      });
      if (res.ok) return { ok: true };
      const problem: unknown = await res.json().catch(() => null);
      const code = z.object({ code: z.string() }).safeParse(problem);
      if (res.status === 400) return { ok: false, error: 'reason' };
      if (code.success && code.data.code === 'FEATURE_NOT_ENABLED') {
        return { ok: false, error: 'notFirstLine' };
      }
      if (res.status === 403) return { ok: false, error: 'notAllowed' };
      if (res.status === 404 || res.status === 409) return { ok: false, error: 'notAvailable' };
      return { ok: false, error: 'generic' };
    },
    refund: async (id, reason, idempotencyKey, stepUpToken) => {
      const res = await request(`/v1/tenant/transfers/${encodeURIComponent(id)}/refund`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': idempotencyKey,
          ...(stepUpToken ? { 'x-step-up-token': stepUpToken } : {}),
        },
        body: JSON.stringify({ kind: 'FULL', reason }),
      });
      if (res.ok) return { ok: true };
      const problem: unknown = await res.json().catch(() => null);
      const challengeId = challengeOf(res.status, problem);
      if (challengeId) return { ok: false, error: 'stepUp', challengeId };
      if (res.status === 400) return { ok: false, error: 'reason' };
      if (res.status === 403) return { ok: false, error: 'notAllowed' };
      if (res.status === 404 || res.status === 409) return { ok: false, error: 'notRefundable' };
      return { ok: false, error: 'generic' };
    },
    payoutAction: async (id, action, reason, idempotencyKey, stepUpToken) => {
      const res = await request(
        `/v1/tenant/transfers/${encodeURIComponent(id)}/actions/${encodeURIComponent(action)}`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'idempotency-key': idempotencyKey,
            ...(stepUpToken ? { 'x-step-up-token': stepUpToken } : {}),
          },
          body: JSON.stringify({ reason }),
        },
      );
      if (res.ok) return { ok: true };
      const problem: unknown = await res.json().catch(() => null);
      const challengeId = challengeOf(res.status, problem);
      if (challengeId) return { ok: false, error: 'stepUp', challengeId };
      if (res.status === 400) return { ok: false, error: 'reason' };
      if (res.status === 403) return { ok: false, error: 'notAllowed' };
      if (res.status === 404 || res.status === 409) return { ok: false, error: 'notPossible' };
      return { ok: false, error: 'generic' };
    },
    verifyStepUp: async (challengeId, code) => {
      const res = await request(`/v1/me/step-up/${encodeURIComponent(challengeId)}/verify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      });
      return stepUpResultOf(res.status, await res.json().catch(() => null));
    },
  };
}

const FILTERS = [
  'ALL',
  'IN_PROGRESS',
  'ON_HOLD',
  'NEEDS_ACTION',
  'DELIVERED',
  'REFUNDED',
  'CLOSED',
] as const;
const countsSchema = z.object({
  counts: z.object(
    Object.fromEntries(FILTERS.map((f) => [f, z.number().int().nonnegative()])) as Record<
      TransferFilter,
      z.ZodNumber
    >,
  ),
  cap: z.number().int().positive(),
});

function mockSource(): TransfersSource {
  const api = getTenantApi();
  return {
    list: (params) => api.listTransfers(params),
    counts: async (q) => {
      const entries = await Promise.all(
        FILTERS.map(
          async (f) =>
            [f, (await api.listTransfers({ limit: 200, filter: f, q })).data.length] as const,
        ),
      );
      return { counts: Object.fromEntries(entries) as Record<TransferFilter, number>, cap: 200 };
    },
    get: (id) => api.getTransfer(id),
    release: async () => ({ ok: false, error: 'notAllowed' }),
    escalate: async () => ({ ok: false, error: 'notAllowed' }),
    refund: async () => ({ ok: false, error: 'notAllowed' }),
    payoutAction: async () => ({ ok: false, error: 'notAllowed' }),
    verifyStepUp: async () => ({ kind: 'error' }),
  };
}

export function transfersSource(): TransfersSource {
  const baseUrl = process.env.NEXUS_API_URL;
  return baseUrl ? httpSource(baseUrl) : mockSource();
}

/** True when the console reads the real API (the footer and overview then say what is still sample). */
export function apiConnected(): boolean {
  return Boolean(process.env.NEXUS_API_URL);
}
