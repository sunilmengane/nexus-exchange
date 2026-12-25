// story: C3-01 · screen M07 · POST /v1/customer/kyc/submit: the answers go for checking.
import { forward } from '../forward';

export async function POST() {
  return forward('/v1/customer/kyc/submit', 'POST');
}
