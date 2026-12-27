'use server';
// story: T4-01 · screen: /t/{slug}/compliance/kyc · The first line's KYC decisions (🔐), its code
// check and its document views, as the signed-in staff member. The API decides everything.
import { revalidatePath } from 'next/cache';
import type { StepUpResult } from '@nexus/web-auth/step-up-result';
import type { KycDecisionState } from '../../../../../components/compliance/kyc-decision';
import type { ShownDocument } from '../../../../../components/compliance/kyc-document-view';
import {
  decideKycAs,
  openKycDocumentAs,
  verifyKycCodeAs,
} from '../../../../../lib/kyc-review-actions';

export async function decideKyc(
  _previous: KycDecisionState,
  form: FormData,
): Promise<KycDecisionState> {
  const state = await decideKycAs('tenant', form);
  if (state.done) revalidatePath('/t/[tenantSlug]/compliance/kyc', 'page');
  return state;
}

export async function verifyKycCode(challengeId: string, code: string): Promise<StepUpResult> {
  return verifyKycCodeAs('tenant', challengeId, code);
}

export async function openKycDocument(
  applicantId: string,
  documentId: string,
  reason: string,
): Promise<ShownDocument | null> {
  return openKycDocumentAs('tenant', applicantId, documentId, reason);
}
