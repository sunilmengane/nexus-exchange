// story: C3-01 · screens M05–M07 · 11 §3.2 GET /customer/kyc · The signed-in customer's ID check,
// read on the server with their own access token. Without NEXUS_API_URL (local work without the API,
// unit tests) the sample customer is already verified.
import { redirect } from 'next/navigation';
import { APPROVED_KYC, kycSchema, type Kyc } from '../kyc/wizard';
import { callApi } from './recipients-source';

export async function getKyc(): Promise<Kyc> {
  if (!process.env.NEXUS_API_URL) return APPROVED_KYC;
  const res = await callApi('/v1/customer/kyc');
  if (res.status === 401) redirect('/login?ended=1');
  // Staff or a business: the personal wizard is not theirs (403); nothing to ask here.
  if (res.status === 403) return APPROVED_KYC;
  if (!res.ok) throw new Error(`/v1/customer/kyc answered ${res.status}`);
  return kycSchema.parse(await res.json());
}
