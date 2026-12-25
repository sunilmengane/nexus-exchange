'use server';
// story: T4-01 · screen: /admin/compliance/kyc · The MLRO's KYC decisions and document views, as the
// signed-in person. The API checks that they are the MLRO; this only passes the input on.
import { revalidatePath } from 'next/cache';
import type { KycDecisionState } from '../../../../components/compliance/kyc-decision';
import type { ShownDocument } from '../../../../components/compliance/kyc-document-view';
import { decideKycAs, openKycDocumentAs } from '../../../../lib/kyc-review-actions';

export async function decideKyc(
  _previous: KycDecisionState,
  form: FormData,
): Promise<KycDecisionState> {
  const state = await decideKycAs('platform', form);
  if (state.done) revalidatePath('/admin/compliance/kyc');
  return state;
}

export async function openKycDocument(
  applicantId: string,
  documentId: string,
  reason: string,
): Promise<ShownDocument | null> {
  return openKycDocumentAs('platform', applicantId, documentId, reason);
}
