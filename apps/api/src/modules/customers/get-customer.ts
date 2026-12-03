// story: T2-02 · screen T04 · 11 §3.3 (GET /v1/tenant/customers/{id}) · 02 §6 · rules 4, 11, 12
// One customer for the Customer 360 overview, inside the caller's withTenant() transaction (RLS: an
// id of another tenant reads as unknown). Personal details leave masked only (rule 11: phone keeps
// its last four digits, date of birth its year, address its town); revealing them is a separate,
// audited call. Statuses leave as staff views, never raw compliance states (rule 12).
// Transfers, devices, recipients and tickets have no tables yet (P4, C6, T10): until they do the
// counts are zero and the lists empty, never sample data.
import { staffCustomerView, maskAddress, maskDateOfBirth, type Money } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';
import { decryptField, type TenantKeys } from '../../security';
import { maskedAccountContact } from '../identity';
import { displayName, type CustomerListItem } from './list-customers';

/** Money as it leaves the API: minor units as a string (rule 1). */
export interface MoneyJson {
  readonly amountMinor: string;
  readonly currency: string;
}

export interface LimitWindow {
  readonly window: 'ROLLING_30_DAYS' | 'ROLLING_365_DAYS';
  readonly used: MoneyJson;
  /** Null: set per approval (e.g. Tier 3). */
  readonly limit: MoneyJson | null;
}

export interface CustomerDetail extends CustomerListItem {
  readonly stats: {
    readonly transferCount: number;
    readonly averageTransfer: MoneyJson | null;
    readonly lastActiveAt: string | null;
    readonly openTickets: number;
  };
  readonly personal: {
    readonly phoneMasked: string | null;
    readonly dateOfBirthMasked: string | null;
    readonly addressMasked: string | null;
    readonly nationalities: string[];
    readonly occupation: string | null;
  } | null;
  readonly limits: { readonly reviewedAt: string | null; readonly windows: LimitWindow[] };
  readonly devices: never[];
  readonly recipients: never[];
}

/** The tier's monthly send limit (settings kyc.tier1, kyc.tier2, limits.biz_monthly; rule 10). */
export type TierLimit = (tier: string | null) => Promise<Money | null | undefined>;

interface Row {
  id: string;
  customer_ref: string;
  type: 'INDIVIDUAL' | 'BUSINESS';
  status: Parameters<typeof staffCustomerView>[0];
  kyc_tier: string | null;
  risk_band: CustomerListItem['riskBand'];
  created_at: Date;
  first_name: string | null;
  last_name: string | null;
  legal_name: string | null;
  trading_name: string | null;
  dob: string | null;
  address: string | null;
  nationality: string[] | null;
  occupation: string | null;
  account_id: string | null;
}

const ZERO_GBP = { amountMinor: '0', currency: 'GBP' } as const;
const toJson = (m: Money): MoneyJson => ({ amountMinor: m.minor.toString(), currency: m.currency });

/** The town of a decrypted address (09: address jsonb🔒), or null if it has none. */
function townOf(address: string): string | null {
  try {
    const parsed: unknown = JSON.parse(address);
    if (parsed && typeof parsed === 'object' && 'city' in parsed) {
      return typeof parsed.city === 'string' ? parsed.city : null;
    }
  } catch {
    // Not JSON: no town we can show safely.
  }
  return null;
}

export async function getCustomerDetail(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  id: string,
  tierLimit: TierLimit,
): Promise<CustomerDetail | null> {
  const { rows } = await sql<Row>`
    select c.id, c.customer_ref, c.type, c.status, c.kyc_tier, c.risk_band, c.created_at,
           p.first_name, p.last_name, p.dob, p.address, p.nationality, p.occupation,
           b.legal_name, b.trading_name,
           (select cu.user_id from customer.customer_user cu
             where cu.customer_id = c.id and cu.status = 'ACTIVE'
             order by cu.user_id limit 1) as account_id
    from customer.customer c
    left join customer.individual_profile p on p.customer_id = c.id
    left join customer.business b on b.customer_id = c.id
    where c.id = ${id}::uuid`.execute(trx);
  const r = rows[0];
  if (!r) return null;

  const contact = r.account_id ? await maskedAccountContact(trx, r.account_id) : null;
  const limit = await tierLimit(r.kyc_tier);
  // Usage comes from the customer's transfers (06 §6.1), which arrive with P4: zero until then.
  const windows: LimitWindow[] =
    limit === undefined
      ? []
      : [{ window: 'ROLLING_30_DAYS', used: ZERO_GBP, limit: limit ? toJson(limit) : null }];

  return {
    id: r.id,
    ref: r.customer_ref,
    name: displayName(keys, r),
    emailMasked: contact?.emailMasked ?? null,
    type: r.type,
    tier: r.kyc_tier,
    staffStatus: staffCustomerView(r.status),
    riskBand: r.risk_band,
    sentLifetime: ZERO_GBP,
    joinedAt: r.created_at.toISOString(),
    stats: {
      transferCount: 0,
      averageTransfer: null,
      lastActiveAt: contact?.lastLoginAt?.toISOString() ?? null,
      openTickets: 0,
    },
    personal:
      r.type === 'BUSINESS'
        ? null
        : {
            phoneMasked: contact?.phoneMasked ?? null,
            dateOfBirthMasked: r.dob ? maskDateOfBirth(decryptField(keys, 'dob', r.dob)) : null,
            addressMasked: r.address
              ? maskAddress(townOf(decryptField(keys, 'address', r.address)))
              : null,
            nationalities: r.nationality ?? [],
            occupation: r.occupation,
          },
    limits: { reviewedAt: null, windows },
    devices: [],
    recipients: [],
  };
}
