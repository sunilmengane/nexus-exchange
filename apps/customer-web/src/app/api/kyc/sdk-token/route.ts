// story: C3-01 · screen M06 · POST /v1/customer/kyc/sdk-token: the token for the ID provider's SDK.
import { forward } from '../forward';

export async function POST() {
  return forward('/v1/customer/kyc/sdk-token', 'POST');
}
