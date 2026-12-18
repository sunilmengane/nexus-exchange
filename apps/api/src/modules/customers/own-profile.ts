// story: C11-01 · screens W01, W02 · 11 §3.2 (GET /v1/me/profile) · rules 4, 11, 13 · The signed-in
// customer's own name, for the greeting and the account chip.
import { sql, type Transaction } from '@nexus/db';
import { decryptField, type TenantKeys } from '../../security';
import { customerLegalName } from './customer-name';
import { customerType } from './customer-type';

export interface OwnProfile {
  readonly id: string;
  readonly customerType: 'PERSONAL' | 'BUSINESS';
  /** null for a business, and for a person whose name is not collected yet. */
  readonly firstName: string | null;
  readonly displayName: string | null;
}

export async function ownProfile(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  customerId: string,
): Promise<OwnProfile | null> {
  const type = await customerType(trx, customerId);
  if (!type) return null;
  const { rows } = await sql<{ first_name: string | null }>`
    select first_name from customer.individual_profile
    where customer_id = ${customerId}::uuid`.execute(trx);
  const first = rows[0]?.first_name;
  return {
    id: customerId,
    customerType: type === 'BUSINESS' ? 'BUSINESS' : 'PERSONAL',
    firstName: first ? decryptField(keys, 'first_name', first) : null,
    displayName: await customerLegalName(trx, keys, customerId),
  };
}
