// story: C8-02 · BR-PI-04, BR-PI-11 · The customer's own name, for first-party payment checks (card
// name, payer name). Returns the individual's first and last name or the business's legal name.
import { sql, type Transaction } from '@nexus/db';
import { decryptField, type TenantKeys } from '../../security';

export async function customerLegalName(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  customerId: string,
): Promise<string | null> {
  const { rows } = await sql<{
    first_name: string | null;
    last_name: string | null;
    legal_name: string | null;
  }>`
    select p.first_name, p.last_name, b.legal_name
    from customer.customer c
    left join customer.individual_profile p on p.customer_id = c.id
    left join customer.business b on b.customer_id = c.id
    where c.id = ${customerId}::uuid`.execute(trx);
  const r = rows[0];
  if (!r) return null;
  if (r.first_name && r.last_name) {
    return `${decryptField(keys, 'first_name', r.first_name)} ${decryptField(keys, 'last_name', r.last_name)}`;
  }
  return r.legal_name; // a business's legal name is not encrypted (public register data)
}
