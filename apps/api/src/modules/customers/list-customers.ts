// story: T2-01 · screen T03 · 09 §3 · 11 §1 (lists, cursor pagination, q) · rules 4, 11, 12
// The tenant's customers for staff, inside the caller's withTenant() transaction (RLS: this tenant
// only). Names are decrypted with the tenant's key; emails come masked from the identity module;
// statuses leave only as staff views (07 §5, OQ-61), never raw compliance states. Search: reference
// prefix, exact full name (HMAC, P17-01) or exact email: encrypted names cannot be searched partially.
import {
  CUSTOMER_STATUSES,
  staffCustomerView,
  type CustomerStatus,
  type StaffCustomerGroup,
  type StaffCustomerView,
} from '@nexus/core';
import { sql, type RawBuilder, type Transaction } from '@nexus/db';
import { decryptField, searchHash, type TenantKeys } from '../../security';
import { accountIdsWithEmail, maskedEmails } from '../identity';

export const CUSTOMER_FILTERS = [
  'ALL',
  'INDIVIDUAL',
  'BUSINESS',
  'NEEDS_REVIEW',
  'RESTRICTED',
] as const;
export type CustomerFilter = (typeof CUSTOMER_FILTERS)[number];

export interface CustomerListItem {
  readonly id: string;
  readonly ref: string;
  readonly name: string;
  readonly emailMasked: string | null;
  readonly type: 'INDIVIDUAL' | 'BUSINESS';
  readonly tier: string | null;
  readonly staffStatus: StaffCustomerView;
  readonly riskBand: 'LOW' | 'MEDIUM' | 'HIGH' | null;
  /** Lifetime sent from the ledger (T1-05); zero until the ledger exists. */
  readonly sentLifetime: { readonly amountMinor: string; readonly currency: 'GBP' };
  readonly joinedAt: string;
}

export interface ListCustomersParams {
  readonly filter: CustomerFilter;
  readonly q: string;
  readonly cursor: string | null;
  readonly limit: number;
}

const statusesIn = (group: StaffCustomerGroup): CustomerStatus[] =>
  CUSTOMER_STATUSES.filter((s) => staffCustomerView(s).group === group);

/** The search condition shared by the list and the counts. */
async function searchCondition(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  q: string,
): Promise<RawBuilder<unknown>> {
  const query = q.trim();
  if (query === '') return sql`true`;
  const ref = /^(CUS|BUS)-?\d*$/i.test(query) ? `${query.toUpperCase()}%` : null;
  const accounts = query.includes('@') ? await accountIdsWithEmail(trx, query) : [];
  return sql`(
    (${ref}::text is not null and c.customer_ref like ${ref})
    or p.name_search_hash = ${searchHash(keys, 'full_name', query)}
    or lower(b.legal_name) = ${query.toLowerCase()}
    or lower(b.trading_name) = ${query.toLowerCase()}
    or exists (select from customer.customer_user cu
               where cu.customer_id = c.id and cu.user_id = any(${accounts}::uuid[]))
  )`;
}

function filterCondition(filter: CustomerFilter): RawBuilder<unknown> {
  switch (filter) {
    case 'ALL':
      return sql`true`;
    case 'INDIVIDUAL':
    case 'BUSINESS':
      return sql`c.type = ${filter}`;
    case 'NEEDS_REVIEW':
    case 'RESTRICTED':
      return sql`c.status = any(${statusesIn(filter)}::text[])`;
  }
}

/** The name staff see: a business's trading (or legal) name, a person's decrypted full name. */
export function displayName(
  keys: TenantKeys,
  r: Pick<
    Row,
    'type' | 'customer_ref' | 'first_name' | 'last_name' | 'legal_name' | 'trading_name'
  >,
): string {
  if (r.type === 'BUSINESS') return r.trading_name ?? r.legal_name ?? r.customer_ref;
  return (
    [r.first_name, r.last_name]
      .map((v, i) => (v ? decryptField(keys, i === 0 ? 'first_name' : 'last_name', v) : ''))
      .join(' ')
      .trim() || r.customer_ref
  );
}

interface Row {
  id: string;
  customer_ref: string;
  type: 'INDIVIDUAL' | 'BUSINESS';
  status: CustomerStatus;
  kyc_tier: string | null;
  risk_band: CustomerListItem['riskBand'];
  created_at: Date;
  first_name: string | null;
  last_name: string | null;
  legal_name: string | null;
  trading_name: string | null;
  account_id: string | null;
}

export async function listCustomers(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  { filter, q, cursor, limit }: ListCustomersParams,
): Promise<{ data: CustomerListItem[]; nextCursor: string | null }> {
  const search = await searchCondition(trx, keys, q);
  const after = cursor
    ? sql`(c.created_at, c.id) < (select created_at, id from customer.customer where id = ${cursor}::uuid)`
    : sql`true`;
  const { rows } = await sql<Row>`
    select c.id, c.customer_ref, c.type, c.status, c.kyc_tier, c.risk_band, c.created_at,
           p.first_name, p.last_name, b.legal_name, b.trading_name,
           (select cu.user_id from customer.customer_user cu
             where cu.customer_id = c.id and cu.status = 'ACTIVE'
             order by cu.user_id limit 1) as account_id
    from customer.customer c
    left join customer.individual_profile p on p.customer_id = c.id
    left join customer.business b on b.customer_id = c.id
    where ${filterCondition(filter)} and ${search} and ${after}
    order by c.created_at desc, c.id desc
    limit ${limit + 1}`.execute(trx);

  const page = rows.slice(0, limit);
  const emails = await maskedEmails(
    trx,
    page.flatMap((r) => (r.account_id ? [r.account_id] : [])),
  );
  const data = page.map((r): CustomerListItem => {
    return {
      id: r.id,
      ref: r.customer_ref,
      name: displayName(keys, r),
      emailMasked: r.account_id ? (emails.get(r.account_id) ?? null) : null,
      type: r.type,
      tier: r.kyc_tier,
      staffStatus: staffCustomerView(r.status),
      riskBand: r.risk_band,
      sentLifetime: { amountMinor: '0', currency: 'GBP' },
      joinedAt: r.created_at.toISOString(),
    };
  });
  return { data, nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null };
}

/** How many customers each T03 chip would show, for the same search. */
export async function countCustomers(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  q: string,
): Promise<Record<CustomerFilter, number>> {
  const search = await searchCondition(trx, keys, q);
  const { rows } = await sql<Record<CustomerFilter, number>>`
    select count(*)::int as "ALL",
           count(*) filter (where c.type = 'INDIVIDUAL')::int as "INDIVIDUAL",
           count(*) filter (where c.type = 'BUSINESS')::int as "BUSINESS",
           count(*) filter (where c.status = any(${statusesIn('NEEDS_REVIEW')}::text[]))::int as "NEEDS_REVIEW",
           count(*) filter (where c.status = any(${statusesIn('RESTRICTED')}::text[]))::int as "RESTRICTED"
    from customer.customer c
    left join customer.individual_profile p on p.customer_id = c.id
    left join customer.business b on b.customer_id = c.id
    where ${search}`.execute(trx);
  return rows[0] ?? { ALL: 0, INDIVIDUAL: 0, BUSINESS: 0, NEEDS_REVIEW: 0, RESTRICTED: 0 };
}
