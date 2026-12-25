// story: P8-03 · screen: S10 (compliance queues) · 11 §3 platform · Where the MLRO's case queue comes
// from. With NEXUS_API_URL set it is the real API, called from the server with the signed-in
// person's own access token: the API decides who may see or do anything (MLRO only). Without it
// (local work without the API, unit tests) the queue shows a sample note and nothing can be decided.
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { createSupabaseServer } from '@nexus/web-auth/server';

export const CASE_ACTIONS = [
  'RELEASE',
  'ESCALATE',
  'REJECT',
  'FREEZE',
  'UNFREEZE',
  'UNFREEZE_REFUND',
  'ASSIGN',
  'RESCREEN',
] as const;
export type CaseAction = (typeof CASE_ACTIONS)[number];
export type CaseView = 'OPEN' | 'CLOSED' | 'ALL';

export const caseSchema = z.object({
  id: z.uuid(),
  tenantId: z.uuid(),
  transferId: z.uuid(),
  transferRef: z.string(),
  source: z.enum(['SCREENING_HIT', 'RULE_HOLD', 'MANUAL_APPROVAL']),
  status: z.enum(['OPEN', 'IN_REVIEW', 'INFO_REQUESTED', 'ESCALATED_TO_MLRO', 'DECIDED', 'CLOSED']),
  level: z.enum(['FIRST_LINE', 'MLRO']),
  assignedTo: z.uuid().nullable(),
  frozen: z.boolean(),
  slaDueAt: z.iso.datetime(),
  slaBreached: z.boolean(),
  decision: z.enum(['CLEARED', 'REJECTED']).nullable(),
  decisionRationale: z.string().nullable(),
  decidedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  incomplete: z.boolean(),
  actions: z.array(z.enum(CASE_ACTIONS)),
});
export type ComplianceCase = z.infer<typeof caseSchema>;

const detailSchema = caseSchema.extend({
  events: z.array(
    z.object({
      id: z.string(),
      type: z.string(),
      body: z.string().nullable(),
      actorType: z.string(),
      at: z.iso.datetime(),
    }),
  ),
});
export type ComplianceCaseDetail = z.infer<typeof detailSchema>;

export type CaseOutcome =
  { ok: true } | { ok: false; error: 'reason' | 'notAllowed' | 'notAvailable' | 'generic' };

export interface ComplianceSource {
  /** True when this is the real API (not the sample mode). */
  readonly live: boolean;
  list(view: CaseView): Promise<ComplianceCase[]>;
  /** Null when unknown (404). Opening a case is audited by the API. */
  get(id: string): Promise<ComplianceCaseDetail | null>;
  decide(id: string, decision: CaseAction, reason: string): Promise<CaseOutcome>;
  assign(id: string): Promise<CaseOutcome>;
  rescreen(id: string): Promise<CaseOutcome>;
}

async function accessToken(): Promise<string> {
  const supabase = await createSupabaseServer();
  // The middleware has already checked this session with Supabase Auth on this request.
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) redirect('/login');
  return token;
}

const outcomeOf = (status: number): CaseOutcome => {
  if (status >= 200 && status < 300) return { ok: true };
  if (status === 400) return { ok: false, error: 'reason' };
  if (status === 403) return { ok: false, error: 'notAllowed' };
  if (status === 404 || status === 409) return { ok: false, error: 'notAvailable' };
  return { ok: false, error: 'generic' };
};

function httpSource(baseUrl: string): ComplianceSource {
  const base = '/v1/platform/compliance/cases';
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
  const post = async (path: string, body?: unknown): Promise<CaseOutcome> => {
    const res = await request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    return outcomeOf(res.status);
  };
  return {
    live: true,
    list: async (view) => {
      const res = await request(`${base}?${new URLSearchParams({ view })}`);
      // Not the MLRO: the same answer as an empty queue would be a lie; say so.
      if (res.status === 403) return [];
      if (!res.ok) throw new Error(`API ${base} answered ${res.status}`);
      return z.object({ data: z.array(caseSchema) }).parse(await res.json()).data;
    },
    get: async (id) => {
      const res = await request(`${base}/${encodeURIComponent(id)}`);
      if (res.status === 404 || res.status === 403) return null;
      if (!res.ok) throw new Error(`API ${base}/{id} answered ${res.status}`);
      return detailSchema.parse(await res.json());
    },
    decide: (id, decision, reason) =>
      post(`${base}/${encodeURIComponent(id)}/decision`, { decision, reason }),
    assign: (id) => post(`${base}/${encodeURIComponent(id)}/assign`),
    rescreen: (id) => post(`${base}/${encodeURIComponent(id)}/rescreen`),
  };
}

/** Sample mode: no cases, nothing to decide. */
const sampleSource: ComplianceSource = {
  live: false,
  list: async () => [],
  get: async () => null,
  decide: async () => ({ ok: false, error: 'generic' }),
  assign: async () => ({ ok: false, error: 'generic' }),
  rescreen: async () => ({ ok: false, error: 'generic' }),
};

export function complianceSource(): ComplianceSource {
  const url = process.env.NEXUS_API_URL;
  return url ? httpSource(url) : sampleSource;
}
