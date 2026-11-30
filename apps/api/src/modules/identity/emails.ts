// story: T2-01 · 08 §4 (identity owns identity.*) · rule 11 · Account emails for other modules, inside
// the caller's withTenant() transaction (RLS: the tenant's own accounts only). Other modules get
// masked emails or account ids, never the email itself.
import { maskEmail } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';

/** Masked email per account id ("t•••@mail.co.uk"). */
export async function maskedEmails(
  trx: Transaction<unknown>,
  accountIds: readonly string[],
): Promise<Map<string, string>> {
  if (accountIds.length === 0) return new Map();
  const { rows } = await sql<{ id: string; email_ci: string }>`
    select id, email_ci from identity.user_account where id = any(${[...accountIds]}::uuid[])`.execute(
    trx,
  );
  return new Map(rows.map((r) => [r.id, maskEmail(r.email_ci)]));
}

/** Account ids with exactly this email (case-insensitive): exact match only, never partial. */
export async function accountIdsWithEmail(
  trx: Transaction<unknown>,
  email: string,
): Promise<string[]> {
  const { rows } = await sql<{ id: string }>`
    select id from identity.user_account where email_ci = ${email.trim().toLowerCase()}`.execute(
    trx,
  );
  return rows.map((r) => r.id);
}

/**
 * P22-04 · The full email of one account, only to send that person a message (auth codes). Inside
 * the caller's withTenant() transaction. Never logged, never returned to another person.
 */
export async function accountEmailForMessage(
  trx: Transaction<unknown>,
  accountId: string,
): Promise<string | null> {
  const { rows } = await sql<{ email_ci: string }>`
    select email_ci from identity.user_account where id = ${accountId}`.execute(trx);
  return rows[0]?.email_ci ?? null;
}
