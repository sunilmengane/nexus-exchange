// story: T2-01 · 08 §4 (identity owns identity.*) · rule 11 · Account emails for other modules, inside
// the caller's withTenant() transaction (RLS: the tenant's own accounts only). Other modules get
// masked emails or account ids, never the email itself.
import { maskEmail, maskPhone } from '@nexus/core';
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

/** T2-02 · What staff see of an account: masked email and phone, and when it last signed in. */
export interface AccountContact {
  readonly emailMasked: string;
  readonly phoneMasked: string | null;
  readonly lastLoginAt: Date | null;
}

/** Masked contact details of one account, or null when it is not this tenant's. */
export async function maskedAccountContact(
  trx: Transaction<unknown>,
  accountId: string,
): Promise<AccountContact | null> {
  const { rows } = await sql<{
    email_ci: string;
    phone_e164: string | null;
    last_login_at: Date | null;
  }>`
    select email_ci, phone_e164, last_login_at from identity.user_account
    where id = ${accountId}`.execute(trx);
  const row = rows[0];
  if (!row) return null;
  return {
    emailMasked: maskEmail(row.email_ci),
    phoneMasked: row.phone_e164 ? maskPhone(row.phone_e164) : null,
    lastLoginAt: row.last_login_at,
  };
}

/**
 * P12-01 · Where to send one person a message about their own transfer: the account's email and
 * phone (E.164), or null when the account is not active (a deactivated person is not written to,
 * as with the auth codes). Inside the caller's transaction. Never logged, never shown to others.
 */
export async function accountContactForMessage(
  trx: Transaction<unknown>,
  accountId: string,
): Promise<{ email: string; phone: string | null } | null> {
  const { rows } = await sql<{ email_ci: string; phone_e164: string | null; status: string }>`
    select email_ci, phone_e164, status from identity.user_account where id = ${accountId}`.execute(
    trx,
  );
  const row = rows[0];
  return row?.status === 'ACTIVE' ? { email: row.email_ci, phone: row.phone_e164 } : null;
}
