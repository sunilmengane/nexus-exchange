// story: T4-01 · screens /t/{slug}/compliance/kyc and /admin/compliance/kyc (23 §3) · 11 §3 ·
// Where the KYC review queue comes from. With NEXUS_API_URL set it is the real API, called from the
// server with the signed-in staff member's own access token: the API decides who may see or decide
// anything (the tenant's first line, or the Client's MLRO). Without it (local work without the API,
// unit tests) the queue is empty with a sample note and nothing can be decided.
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { createSupabaseServer } from '@nexus/web-auth/server';
import { challengeOf, stepUpResultOf, type StepUpResult } from '@nexus/web-auth/step-up-result';

export const KYC_DECISIONS = ['APPROVE', 'REQUEST_INFO', 'REJECT', 'ESCALATE'] as const;
export type KycDecision = (typeof KYC_DECISIONS)[number];
export const KYC_TIERS = ['T1', 'T2', 'T3'] as const;
export const KYC_REJECT_REASONS = [
  'DOCUMENT_UNREADABLE',
  'DOCUMENT_EXPIRED',
  'DOCUMENT_TAMPERED',
  'NAME_MISMATCH',
  'SELFIE_MISMATCH',
  'UNDER_AGE',
  'RESIDENCE_NOT_SUPPORTED',
  'SCREENING_MATCH',
  'SUSPECTED_FRAUD',
  'OTHER',
] as const;
export const KYC_INFO_TEMPLATES = [
  'kyc.info.clearer_document',
  'kyc.info.other_document',
  'kyc.info.new_selfie',
  'kyc.info.proof_of_address',
] as const;
/** Who is looking: the tenant's first line or the Client's MLRO (a different API path). */
export type KycScope = 'tenant' | 'platform';

export const kycItemSchema = z.object({
  id: z.uuid(),
  tenantId: z.uuid(),
  customerId: z.uuid(),
  customerName: z.string(),
  status: z.string(),
  level: z.enum(['FIRST_LINE', 'MLRO']),
  pendingSince: z.iso.datetime(),
  slaDueAt: z.iso.datetime(),
  slaBreached: z.boolean(),
  providerResult: z.enum(['GREEN', 'RED', 'AMBER']).nullable(),
  providerLabels: z.array(z.string()),
  screening: z.enum(['CLEAR', 'POTENTIAL_MATCH']).nullable(),
  mlroReferral: z.string().nullable(),
  escalated: z.boolean(),
  /** The tenant's names could not be read: the name is empty (T4-01 review fix). */
  nameUnavailable: z.boolean().default(false),
  actions: z.array(z.enum(KYC_DECISIONS)),
  /** C3-02: a request to raise a limit (at targetTier) or the onboarding ID check. */
  kind: z.enum(['ONBOARDING', 'TIER_UPGRADE']).default('ONBOARDING'),
  targetTier: z.enum(['T2', 'T3']).nullable().default(null),
  /** The information requests REQUEST_INFO may make here (an upgrade: uploads only, rule 14). */
  infoTemplates: z.array(z.enum(KYC_INFO_TEMPLATES)).default([...KYC_INFO_TEMPLATES]),
});
export type KycItem = z.infer<typeof kycItemSchema>;

export const kycDetailSchema = kycItemSchema.extend({
  customer: z.object({
    name: z.string(),
    country: z.string(),
    dateOfBirthMasked: z.string().nullable(),
  }),
  checks: z.array(
    z.object({
      type: z.string(),
      result: z.enum(['GREEN', 'RED', 'AMBER']),
      documentId: z.uuid().nullable(),
      at: z.iso.datetime(),
    }),
  ),
  events: z.array(
    z.object({
      type: z.string(),
      level: z.enum(['FIRST_LINE', 'MLRO']),
      tier: z.string().nullable(),
      reasonCode: z.string().nullable(),
      templateKey: z.string().nullable(),
      rationale: z.string(),
      actorType: z.string(),
      at: z.iso.datetime(),
    }),
  ),
});
export type KycDetail = z.infer<typeof kycDetailSchema>;

const viewSchema = z.object({
  url: z.string(),
  watermarkId: z.string(),
  mime: z.string(),
  expiresAt: z.iso.datetime(),
});
export type KycDocumentView = z.infer<typeof viewSchema>;

export interface KycDecisionInput {
  decision: KycDecision;
  tier?: (typeof KYC_TIERS)[number];
  reasonCode?: (typeof KYC_REJECT_REASONS)[number];
  templateKey?: (typeof KYC_INFO_TEMPLATES)[number];
  rationale: string;
}

export type KycOutcome =
  | { ok: true }
  | { ok: false; error: 'input' | 'notAllowed' | 'notAvailable' | 'generic' }
  | { ok: false; error: 'stepUp'; challengeId: string };

export interface KycReviewSource {
  /** True when this is the real API (not the sample mode). */
  readonly live: boolean;
  list(): Promise<KycItem[]>;
  /** Null when unknown or not the caller's (404). Opening an applicant is audited by the API. */
  get(id: string): Promise<KycDetail | null>;
  decide(id: string, input: KycDecisionInput, stepUpToken?: string): Promise<KycOutcome>;
  viewDocument(id: string, documentId: string, reason: string): Promise<KycDocumentView | null>;
  verifyStepUp(challengeId: string, code: string): Promise<StepUpResult>;
}

async function accessToken(): Promise<string> {
  const supabase = await createSupabaseServer();
  // The middleware has already checked this session with Supabase Auth on this request.
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) redirect('/login');
  return token;
}

function httpSource(baseUrl: string, scope: KycScope): KycReviewSource {
  const base = scope === 'tenant' ? '/v1/tenant/compliance/kyc' : '/v1/platform/compliance/kyc';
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
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  return {
    live: true,
    list: async () => {
      const res = await request(base);
      // Not a reviewer: the queue is not theirs to see.
      if (res.status === 403) return [];
      if (!res.ok) throw new Error(`API ${base} answered ${res.status}`);
      return z.object({ data: z.array(kycItemSchema) }).parse(await res.json()).data;
    },
    get: async (id) => {
      const res = await request(`${base}/${encodeURIComponent(id)}`);
      if (res.status === 404 || res.status === 403) return null;
      if (!res.ok) throw new Error(`API ${base}/{id} answered ${res.status}`);
      return kycDetailSchema.parse(await res.json());
    },
    decide: async (id, input, stepUpToken) => {
      const res = await post(
        `${base}/${encodeURIComponent(id)}/decision`,
        input,
        stepUpToken ? { 'x-step-up-token': stepUpToken } : {},
      );
      if (res.ok) return { ok: true };
      const problem = await res.json().catch(() => null);
      const challengeId = challengeOf(res.status, problem);
      if (challengeId) return { ok: false, error: 'stepUp', challengeId };
      if (res.status === 400) return { ok: false, error: 'input' };
      if (res.status === 403) return { ok: false, error: 'notAllowed' };
      if (res.status === 404 || res.status === 409) return { ok: false, error: 'notAvailable' };
      return { ok: false, error: 'generic' };
    },
    viewDocument: async (id, documentId, reason) => {
      const res = await post(
        `${base}/${encodeURIComponent(id)}/documents/${encodeURIComponent(documentId)}/view`,
        { reason },
      );
      if (!res.ok) return null;
      return viewSchema.parse(await res.json());
    },
    verifyStepUp: async (challengeId, code) => {
      const res = await post(`/v1/me/step-up/${encodeURIComponent(challengeId)}/verify`, { code });
      return stepUpResultOf(res.status, await res.json().catch(() => null));
    },
  };
}

/** Sample mode: nothing waiting, nothing to decide. */
const sampleSource: KycReviewSource = {
  live: false,
  list: async () => [],
  get: async () => null,
  decide: async () => ({ ok: false, error: 'generic' }),
  viewDocument: async () => null,
  verifyStepUp: async () => ({ kind: 'error' }),
};

export function kycReviewSource(scope: KycScope): KycReviewSource {
  const url = process.env.NEXUS_API_URL;
  return url ? httpSource(url, scope) : sampleSource;
}
