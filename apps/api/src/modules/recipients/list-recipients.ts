// story: C6-01 · screen W03 · 11 §3 (GET /v1/customer/recipients) · 09 §5 · BR-RC-05 · rules 4, 11, 12
// The signed-in customer's saved recipients, inside their withTenant() transaction: RLS shows a
// customer only their own recipients. Each recipient is read at its current version; names are
// decrypted with the tenant's key; the account number never leaves the API, only its last four
// digits. States leave as the customer view (rule 12: a sanctions block reads like a deleted
// recipient), and deleted recipients are not listed at all.
import {
  customerRecipientView,
  type CustomerRecipientView,
  type RecipientStatus,
} from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';
import { decryptField, type TenantKeys } from '../../security';

/** Field names for encryption and search hashes (the AAD of each value, ADR-016). */
export const RECIPIENT_FIELD = {
  firstName: 'recipient_first_name',
  lastName: 'recipient_last_name',
  businessName: 'recipient_business_name',
  accountNumber: 'recipient_account_number',
  enquiryName: 'recipient_enquiry_name',
} as const;

export const RELATIONSHIPS = ['FAMILY', 'FRIEND', 'BUSINESS', 'SELF', 'OTHER'] as const;
export type Relationship = (typeof RELATIONSHIPS)[number];

export interface CustomerRecipient {
  readonly id: string;
  readonly name: string;
  readonly country: string;
  readonly currency: string;
  readonly bankName: string | null;
  readonly accountLast4: string | null;
  readonly relationship: Relationship;
  readonly isFavourite: boolean;
  readonly customerStatus: CustomerRecipientView;
}

interface Row {
  id: string;
  status: RecipientStatus;
  relationship: Relationship;
  is_favourite: boolean;
  recipient_type: 'INDIVIDUAL' | 'BUSINESS';
  first_name: string | null;
  last_name: string | null;
  business_name: string | null;
  country: string;
  currency: string;
  bank_name: string | null;
  account_last4: string | null;
}

function nameOf(keys: TenantKeys, r: Row): string {
  if (r.recipient_type === 'BUSINESS' && r.business_name) {
    return decryptField(keys, RECIPIENT_FIELD.businessName, r.business_name);
  }
  return [
    r.first_name ? decryptField(keys, RECIPIENT_FIELD.firstName, r.first_name) : '',
    r.last_name ? decryptField(keys, RECIPIENT_FIELD.lastName, r.last_name) : '',
  ]
    .join(' ')
    .trim();
}

/** Favourites first, then newest first (W03). */
export async function listRecipients(
  trx: Transaction<unknown>,
  keys: TenantKeys,
): Promise<CustomerRecipient[]> {
  const { rows } = await sql<Row>`
    select r.id, r.status, r.relationship, r.is_favourite,
           v.recipient_type, v.first_name, v.last_name, v.business_name, v.country, v.currency,
           v.bank_name, v.account_last4
    from recipient.recipient r
    join recipient.recipient_version v on v.recipient_id = r.id and v.version = r.current_version
    where r.status <> 'DELETED'
    order by r.is_favourite desc, r.created_at desc, r.id`.execute(trx);
  return rows.map((r) => ({
    id: r.id,
    name: nameOf(keys, r),
    country: r.country,
    currency: r.currency,
    bankName: r.bank_name,
    accountLast4: r.account_last4,
    relationship: r.relationship,
    isFavourite: r.is_favourite,
    customerStatus: customerRecipientView(r.status),
  }));
}
