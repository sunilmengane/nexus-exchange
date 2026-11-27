// story: P19-05 · Which CustomerApi the app uses. Mock until the real endpoints exist (P19-02), then an
// HTTP client for /v1/public, /v1/me and /v1/customer with the same contract. Server-side only.
import type { CustomerApi } from './customer-api-contract';
import { createMockCustomerApi } from './mock/mock-customer-api';

export { ApiError } from './customer-api-contract';
export type { ApiErrorCode, CustomerApi, TransferFilter } from './customer-api-contract';

// One mock per server process. Next.js bundles each route handler and page separately, so a
// module-level variable would give each bundle its own mock (a quote issued by one route would be
// unknown to the next). globalThis is shared by every bundle in the process.
const holder = globalThis as typeof globalThis & { __nexusMockCustomerApi?: CustomerApi };

export function getCustomerApi(): CustomerApi {
  holder.__nexusMockCustomerApi ??= createMockCustomerApi();
  return holder.__nexusMockCustomerApi;
}
