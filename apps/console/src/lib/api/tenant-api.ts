// story: T1-01 · Which TenantApi the console uses. Mock until /v1/tenant exists (P19-02). Server-only.
import type { TenantApi } from './tenant-api-contract';
import { createMockTenantApi } from './mock/mock-tenant-api';

export type { CustomerFilter, ListParams, TenantApi, TransferFilter } from './tenant-api-contract';

// One mock per server process: Next bundles each route separately, globalThis is shared by all.
const holder = globalThis as typeof globalThis & { __nexusMockTenantApi?: TenantApi };

export function getTenantApi(): TenantApi {
  holder.__nexusMockTenantApi ??= createMockTenantApi();
  return holder.__nexusMockTenantApi;
}
