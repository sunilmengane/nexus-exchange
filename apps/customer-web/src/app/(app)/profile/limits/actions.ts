'use server';
// story: C3-02 · screen: /profile/limits · 11 §3.2 POST /customer/kyc/upgrade-requests · The "Raise
// my limit" button (a same-origin POST): on success the customer is taken to the documents asked for.
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requestLimitUpgrade } from '../../../../lib/api/account-source';

export async function askForUpgrade(formData: FormData) {
  const tier = formData.get('targetTier');
  if (tier !== 'T2' && tier !== 'T3') redirect('/profile/limits?upgrade=failed');
  const asked = await requestLimitUpgrade(tier);
  revalidatePath('/profile/limits');
  redirect(asked ? '/profile/documents' : '/profile/limits?upgrade=failed');
}
