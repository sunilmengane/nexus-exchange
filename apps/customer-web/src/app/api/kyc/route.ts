// story: C3-01 · screen M07 (Verifying…) · GET /v1/customer/kyc for the waiting page's poll.
import { forward } from './forward';

export async function GET() {
  return forward('/v1/customer/kyc', 'GET');
}
