// story: T2-01, T2-02 · screens T03, T04 · Where the Customers list and Customer 360 come from. With NEXUS_API_URL set (always, once
// deployed) it is the real API, called from the server with the signed-in staff member's own access
// token: the API decides what they may see (permission, tenant, RLS). Without it (local work without
// the API, unit tests) the sample mock is used.
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { createSupabaseServer } from '@nexus/web-auth/server';
import {
  pageSchema,
  tenantCustomerDetailSchema,
  tenantCustomerSchema,
  type Page,
  type TenantCustomer,
  type TenantCustomerDetail,
  type TenantTransfer,
} from './schemas';
import { getTenantApi, type CustomerFilter } from './tenant-api';
import { transfersSource } from './transfers-source';

export const CUSTOMER_CHIPS = [
  'ALL',
  'INDIVIDUAL',
  'BUSINESS',
  'NEEDS_REVIEW',
  'RESTRICTED',
] as const;
export type CustomerChip = (typeof CUSTOMER_CHIPS)[number];

export interface CustomersSource {
  list(params: {
    filter: CustomerFilter;
    q: string;
    cursor: string | null;
    limit: number;
  }): Promise<Page<TenantCustomer>>;
  counts(q: string): Promise<Record<CustomerChip, number>>;
  /** T2-02 · one customer, masked; null when unknown or another tenant's (404). */
  get(id: string): Promise<TenantCustomerDetail | null>;
  /** T2-02 transfers tab. */
  transfersOf(customerId: string): Promise<Page<TenantTransfer>>;
}

const count = z.number().int().nonnegative();
const countsSchema = z.object({
  ALL: count,
  INDIVIDUAL: count,
  BUSINESS: count,
  NEEDS_REVIEW: count,
  RESTRICTED: count,
});

function httpSource(baseUrl: string): CustomersSource {
  const call = async <T>(path: string, schema: z.ZodType<T>): Promise<T | null> => {
    const supabase = await createSupabaseServer();
    // The middleware has already checked this session with Supabase Auth on this request.
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) redirect('/login');
    const res = await fetch(new URL(path, baseUrl), {
      headers: { authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 401) redirect('/login');
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`API ${path.split('?')[0]} answered ${res.status}`);
    return schema.parse(await res.json());
  };
  const found = <T>(value: T | null, path: string): T => {
    if (value === null) throw new Error(`API ${path} answered 404`);
    return value;
  };
  return {
    list: async ({ filter, q, cursor, limit }) => {
      const query = new URLSearchParams({ filter, q, limit: String(limit) });
      if (cursor) query.set('cursor', cursor);
      return found(
        await call(`/v1/tenant/customers?${query}`, pageSchema(tenantCustomerSchema)),
        '/v1/tenant/customers',
      );
    },
    counts: async (q) =>
      found(
        await call(`/v1/tenant/customers/counts?${new URLSearchParams({ q })}`, countsSchema),
        '/v1/tenant/customers/counts',
      ),
    get: (id) => call(`/v1/tenant/customers/${encodeURIComponent(id)}`, tenantCustomerDetailSchema),
    transfersOf: (customerId) =>
      transfersSource().list({ customerId, filter: 'ALL', q: '', cursor: null, limit: 50 }),
  };
}

function mockSource(): CustomersSource {
  const api = getTenantApi();
  return {
    list: (params) => api.listCustomers(params),
    async counts(q) {
      const entries = await Promise.all(
        CUSTOMER_CHIPS.map(
          async (f) =>
            [f, (await api.listCustomers({ limit: 200, filter: f, q })).data.length] as const,
        ),
      );
      return Object.fromEntries(entries) as Record<CustomerChip, number>;
    },
    get: (id) => api.getCustomer(id),
    transfersOf: (customerId) => api.listTransfers({ customerId, limit: 50 }),
  };
}

export function customersSource(): CustomersSource {
  const baseUrl = process.env.NEXUS_API_URL;
  return baseUrl ? httpSource(baseUrl) : mockSource();
}
