// story: T4-01 · The work behind the KYC review server actions, shared by the tenant's first line and
// the MLRO pages (each page's own 'use server' file calls these with its scope). The API checks the
// permission, the level, the tier, the step-up token and the state; this only checks the shape.
import { z } from 'zod';
import type { StepUpResult } from '@nexus/web-auth/step-up-result';
import type { KycDecisionState } from '../components/compliance/kyc-decision';
import type { ShownDocument } from '../components/compliance/kyc-document-view';
import {
  KYC_DECISIONS,
  KYC_INFO_TEMPLATES,
  KYC_REJECT_REASONS,
  KYC_TIERS,
  kycReviewSource,
  type KycScope,
} from './api/kyc-review-source';

const decisionInput = z.object({
  applicantId: z.uuid(),
  decision: z.enum(KYC_DECISIONS),
  tier: z.enum(KYC_TIERS).optional(),
  reasonCode: z.enum(KYC_REJECT_REASONS).optional(),
  templateKey: z.enum(KYC_INFO_TEMPLATES).optional(),
  rationale: z.string().trim().min(10).max(1000),
  stepUpToken: z.string().max(128).optional(),
});

const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === 'string' && v !== '' ? v : undefined;
};

export async function decideKycAs(scope: KycScope, form: FormData): Promise<KycDecisionState> {
  const parsed = decisionInput.safeParse({
    applicantId: field(form, 'applicantId'),
    decision: field(form, 'decision'),
    tier: field(form, 'tier'),
    reasonCode: field(form, 'reasonCode'),
    templateKey: field(form, 'templateKey'),
    rationale: field(form, 'rationale') ?? '',
    stepUpToken: field(form, 'stepUpToken'),
  });
  if (!parsed.success) return { error: 'input' };
  const { applicantId, stepUpToken, ...input } = parsed.data;
  const outcome = await kycReviewSource(scope).decide(
    applicantId,
    {
      decision: input.decision,
      rationale: input.rationale,
      ...(input.decision === 'APPROVE' && input.tier ? { tier: input.tier } : {}),
      ...(input.decision === 'REJECT' && input.reasonCode ? { reasonCode: input.reasonCode } : {}),
      ...(input.decision === 'REQUEST_INFO' && input.templateKey
        ? { templateKey: input.templateKey }
        : {}),
    },
    stepUpToken,
  );
  if (outcome.ok) return { error: null, done: true };
  return outcome.error === 'stepUp'
    ? { error: 'stepUp', challengeId: outcome.challengeId }
    : { error: outcome.error };
}

export async function openKycDocumentAs(
  scope: KycScope,
  applicantId: string,
  documentId: string,
  reason: string,
): Promise<ShownDocument | null> {
  const ids = z.object({ a: z.uuid(), d: z.uuid(), r: z.string().trim().min(5).max(500) });
  const ok = ids.safeParse({ a: applicantId, d: documentId, r: reason });
  if (!ok.success) return null;
  const shown = await kycReviewSource(scope).viewDocument(applicantId, documentId, ok.data.r);
  return shown ? { url: shown.url, watermarkId: shown.watermarkId } : null;
}

export async function verifyKycCodeAs(
  scope: KycScope,
  challengeId: string,
  code: string,
): Promise<StepUpResult> {
  if (!z.uuid().safeParse(challengeId).success || !/^\d{6}$/.test(code)) {
    return { kind: 'wrong', remaining: null };
  }
  return kycReviewSource(scope).verifyStepUp(challengeId, code);
}
