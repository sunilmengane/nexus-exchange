// story: C3-01 · screens M05–M07 · 11 §3.2 GET /customer/kyc · The signed-in customer's ID check,
// read on the server with their own access token. Without NEXUS_API_URL (local work without the API,
// unit tests) the sample customer is already verified. Any other failure throws: callers close Send
// rather than assume the customer is verified.
import { redirect, unstable_rethrow } from 'next/navigation';
import { APPROVED_KYC, kycSchema, type Kyc } from '../kyc/wizard';
import { callApi } from './recipients-source';

/** Not a personal customer (403): nothing for the wizard to ask, and Send stays closed here. */
const NOT_PERSONAL: Kyc = {
  ...APPROVED_KYC,
  status: 'NOT_STARTED',
  required: false,
  canSend: false,
};

export async function getKyc(): Promise<Kyc> {
  if (!process.env.NEXUS_API_URL) return APPROVED_KYC;
  const res = await callApi('/v1/customer/kyc');
  if (res.status === 401) redirect('/login?ended=1');
  if (res.status === 403) return NOT_PERSONAL;
  if (!res.ok) throw new Error(`/v1/customer/kyc answered ${res.status}`);
  return kycSchema.parse(await res.json());
}

/** Home's read: null when the status cannot be read (Send then stays closed, nothing redirects). */
export async function getKycOrNull(): Promise<Kyc | null> {
  try {
    return await getKyc();
  } catch (error) {
    unstable_rethrow(error); // the redirect to sign-in
    return null;
  }
}
