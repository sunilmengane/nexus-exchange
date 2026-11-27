// story: T1-01, T1-02, T2-01, T3-01, T3-02 · 11 §3.3 · the contract between console screens and the API.
// Screens depend on this interface only; today it is backed by the mock, P19-02 adds the HTTP client
// for /v1/tenant. Every call runs as the signed-in staff member under their tenant (rule 4).
import type {
  AttentionItem,
  CustomerGroup,
  Dashboard,
  Page,
  Period,
  StaffProfile,
  Tenant,
  TenantCustomer,
  TenantTransfer,
  TenantTransferDetail,
  TransferGroup,
} from './schemas';

export type TransferFilter = 'ALL' | TransferGroup;
export type CustomerFilter = 'ALL' | 'INDIVIDUAL' | 'BUSINESS' | CustomerGroup;

export interface ListParams<F> {
  limit?: number;
  cursor?: string | null;
  filter?: F;
  /** Free-text search (11 §1 `q`). */
  q?: string;
}

export interface TenantApi {
  /** The tenant of the signed-in staff member (from the token, never from the URL). */
  getTenant(): Promise<Tenant>;
  /** The signed-in staff member. */
  getStaffProfile(): Promise<StaffProfile>;
  /** GET /v1/tenant/dashboard?period= */
  getDashboard(period: Period): Promise<Dashboard>;
  /** GET /v1/tenant/attention */
  getAttention(): Promise<AttentionItem[]>;
  /** GET /v1/tenant/transfers */
  listTransfers(params?: ListParams<TransferFilter>): Promise<Page<TenantTransfer>>;
  /**
   * GET /v1/tenant/transfers/{id} (T3-02). Null for an unknown id and for another tenant's transfer
   * alike (404, never 403, so existence does not leak across tenants).
   */
  getTransfer(id: string): Promise<TenantTransferDetail | null>;
  /** GET /v1/tenant/customers */
  listCustomers(params?: ListParams<CustomerFilter>): Promise<Page<TenantCustomer>>;
}
