// story: P19-05 · Which CustomerApi the app uses. Mock until the real endpoints exist (P19-02), then an
// HTTP client for /v1/me and /v1/customer with the same contract. Server-side only.
import type { CustomerApi } from './customer-api-contract';
import { createMockCustomerApi } from './mock/mock-customer-api';

export type { CustomerApi, TransferFilter } from './customer-api-contract';

export function getCustomerApi(): CustomerApi {
  return createMockCustomerApi();
}
