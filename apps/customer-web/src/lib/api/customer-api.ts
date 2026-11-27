// story: P19-05 · Which CustomerApi the app uses. Mock until the real endpoints exist (P19-02), then an
// HTTP client for /v1/public, /v1/me and /v1/customer with the same contract. Server-side only.
import type { CustomerApi } from './customer-api-contract';
import { createMockCustomerApi } from './mock/mock-customer-api';

export { ApiError } from './customer-api-contract';
export type { ApiErrorCode, CustomerApi, TransferFilter } from './customer-api-contract';

// One instance per server process, so a transfer created on one request is visible on the next.
let instance: CustomerApi | undefined;

export function getCustomerApi(): CustomerApi {
  instance ??= createMockCustomerApi();
  return instance;
}
