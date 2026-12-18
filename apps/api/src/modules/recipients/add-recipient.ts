// story: C6-02 · screens M10, M18, W03 · 11 §3 (POST /v1/customer/recipients, name-enquiry) ·
// BR-RC-01..03, BR-RC-09, BR-NG-03 · 07 §7 · rules 3, 4, 5, 9, 11, 12
// Adding a Nigerian bank recipient for the signed-in customer:
//   1. the bank must be in the directory and enabled, the NUBAN must pass its check digit (BR-RC-02);
//   2. the name enquiry runs through the port (rule 9), outside any database transaction, with a
//      deterministic reference (rule 5) — never trusted from the browser;
//   3. the typed name is compared with the returned one (BR-RC-03): below 0.6 saving is refused
//      (BR-RC-09), 0.6–0.85 needs the customer's confirmation and is saved with the PARTIAL flag,
//      no account is refused, an unavailable check saves the recipient UNVERIFIED;
//   4. one transaction: DRAFT -> PENDING_VERIFICATION -> outcome through the state machine (rule 3;
//      the database writes history and refuses any other move), the first version with encrypted
//      details, an outbox event per move and an audit event (rule 11).
// Screening (BR-RC-04) arrives with P8-01; until then versions are saved with screening PENDING.
import {
  AppError,
  isValidNuban,
  nameMatchOutcome,
  nameMatchScore,
  recipientTransition,
  type RecipientStatus,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { createHash } from 'node:crypto';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import type { NameEnquiryPort, NameEnquiryResult } from '../integrations';
import { encryptField, searchHash, type TenantKeys } from '../../security';
import { RECIPIENT_FIELD, type Relationship } from './list-recipients';

export interface Bank {
  readonly code: string;
  readonly name: string;
}

/** Enabled banks of a country, by name (M10 bank picker). */
export async function listBanks(trx: Transaction<unknown>, country: string): Promise<Bank[]> {
  const { rows } = await sql<Bank>`
    select bank_code as code, name from recipient.bank_directory
    where country = ${country} and enabled order by name`.execute(trx);
  return rows;
}

async function bankName(trx: Transaction<unknown>, country: string, code: string) {
  const { rows } = await sql<{ name: string }>`
    select name from recipient.bank_directory
    where country = ${country} and bank_code = ${code} and enabled`.execute(trx);
  const bank = rows[0];
  if (!bank) throw new AppError('BANK_DISABLED');
  return bank.name;
}

/** Deterministic per customer, bank and account (rule 5): the same enquiry, the same reference. */
function enquiryReference(customerId: string, bankCode: string, accountNumber: string): string {
  return `ne-${createHash('sha256').update(`${customerId}:${bankCode}:${accountNumber}`).digest('hex').slice(0, 32)}`;
}

/** BR-RC-02 check digit first, then the port; an unknown account reads like a bad number. */
async function enquire(
  port: NameEnquiryPort,
  ctx: TenantContext,
  input: { country: 'NG'; bankCode: string; accountNumber: string },
): Promise<Exclude<NameEnquiryResult, { status: 'NOT_FOUND' }>> {
  if (!isValidNuban(input.bankCode, input.accountNumber)) {
    throw new AppError('INVALID_ACCOUNT_NUMBER');
  }
  const result = await port.nameEnquiry({
    country: input.country,
    bankCode: input.bankCode,
    accountNumber: input.accountNumber,
    reference: enquiryReference(ctx.customerId ?? '', input.bankCode, input.accountNumber),
  });
  if (result.status === 'NOT_FOUND') throw new AppError('INVALID_ACCOUNT_NUMBER');
  return result;
}

export interface AccountCheck {
  /** FOUND: the bank's name for the account. UNAVAILABLE: it can still be saved, unverified. */
  readonly status: 'FOUND' | 'UNAVAILABLE';
  readonly accountName: string | null;
}

/**
 * POST /v1/customer/recipients/name-enquiry (M10): the account holder's name for the customer to
 * check before saving. Throws INVALID_ACCOUNT_NUMBER for a bad NUBAN or an unknown account.
 */
export async function checkAccount(
  port: NameEnquiryPort,
  ctx: TenantContext,
  input: { country: 'NG'; bankCode: string; accountNumber: string },
): Promise<AccountCheck> {
  const result = await enquire(port, ctx, input);
  if (result.status === 'UNAVAILABLE') return { status: 'UNAVAILABLE', accountName: null };
  return { status: 'FOUND', accountName: result.accountName };
}

export interface NewRecipient {
  readonly country: 'NG';
  readonly bankCode: string;
  readonly accountNumber: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly relationship: Relationship;
  /** BR-RC-03: the customer has seen the bank's name and confirms a partial match. */
  readonly confirmPartialMatch: boolean;
}

export interface AddedRecipient {
  readonly id: string;
  readonly status: RecipientStatus;
  readonly nameCheck: 'VERIFIED' | 'PARTIAL' | 'UNVERIFIED';
}

interface Outcome {
  readonly status: 'VERIFIED' | 'UNVERIFIED';
  readonly enquiry: 'VERIFIED' | 'PARTIAL' | 'UNVERIFIED';
  readonly accountName: string | null;
  readonly score: number | null;
  readonly ref: string | null;
}

/** Steps 1–3, before any write. */
async function verify(
  port: NameEnquiryPort,
  ctx: TenantContext,
  input: NewRecipient,
): Promise<Outcome> {
  const result = await enquire(port, ctx, input);
  if (result.status === 'UNAVAILABLE') {
    return {
      status: 'UNVERIFIED',
      enquiry: 'UNVERIFIED',
      accountName: null,
      score: null,
      ref: null,
    };
  }
  const score = nameMatchScore(`${input.firstName} ${input.lastName}`, result.accountName);
  const outcome = nameMatchOutcome(score);
  // BR-RC-09: never saved; the customer corrects the name or the account.
  if (outcome === 'MISMATCH') throw new AppError('NAME_MISMATCH');
  if (outcome === 'PARTIAL' && !input.confirmPartialMatch) {
    // The customer has not confirmed: same code, the screen shows the bank's name to confirm (M18).
    throw new AppError('NAME_MISMATCH', { extra: { confirmable: true } });
  }
  return {
    status: 'VERIFIED',
    enquiry: outcome,
    accountName: result.accountName,
    score,
    ref: result.providerRef,
  };
}

async function move(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  id: string,
  from: RecipientStatus,
  to: RecipientStatus,
  version: number,
): Promise<number> {
  const transition = recipientTransition(from, to);
  const { rows } = await sql<{ version: number }>`
    update recipient.recipient set status = ${to}, version = version + 1
    where id = ${id} and version = ${version} returning version`.execute(trx);
  const next = rows[0]?.version;
  if (next === undefined) throw new AppError('CONFLICT_VERSION');
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${ctx.tenantId}, 'recipient', ${id}, ${transition.event},
            ${JSON.stringify({ recipientId: id, from, to })}::jsonb)`.execute(trx);
  return next;
}

/** Step 4. `trx` is the customer's withTenant() transaction. */
async function save(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  keys: TenantKeys,
  meta: AuditRequestMeta,
  input: NewRecipient,
  outcome: Outcome,
): Promise<AddedRecipient> {
  if (!ctx.customerId) throw new AppError('FORBIDDEN');
  const bank = await bankName(trx, input.country, input.bankCode);
  const accountHash = searchHash(keys, RECIPIENT_FIELD.accountNumber, input.accountNumber);
  // One live recipient per account: the customer already has this one.
  const { rows: same } = await sql<{ id: string; status: RecipientStatus }>`
    select r.id, r.status from recipient.recipient r
    join recipient.recipient_version v on v.recipient_id = r.id and v.version = r.current_version
    where r.status <> 'DELETED' and v.account_hash = ${accountHash}`.execute(trx);
  const existing = same[0];
  if (existing) {
    return {
      id: existing.id,
      status: existing.status,
      nameCheck: outcome.enquiry,
    };
  }

  const { rows } = await sql<{ id: string }>`
    insert into recipient.recipient (tenant_id, customer_id, relationship)
    values (${ctx.tenantId}, ${ctx.customerId}, ${input.relationship}) returning id`.execute(trx);
  const id = rows[0]?.id;
  if (!id) throw new AppError('INTERNAL_ERROR');
  await sql`
    insert into recipient.recipient_version (tenant_id, recipient_id, version, recipient_type,
      first_name, last_name, country, currency, payout_method, bank_code, bank_name,
      account_number, account_hash, account_last4, name_enquiry_status, name_enquiry_name,
      name_match_score, name_enquiry_ref, screening_status)
    values (${ctx.tenantId}, ${id}, 1, 'INDIVIDUAL',
      ${encryptField(keys, RECIPIENT_FIELD.firstName, input.firstName)},
      ${encryptField(keys, RECIPIENT_FIELD.lastName, input.lastName)},
      ${input.country}, 'NGN', 'BANK', ${input.bankCode}, ${bank},
      ${encryptField(keys, RECIPIENT_FIELD.accountNumber, input.accountNumber)}, ${accountHash},
      ${input.accountNumber.slice(-4)}, ${outcome.enquiry},
      ${outcome.accountName ? encryptField(keys, RECIPIENT_FIELD.enquiryName, outcome.accountName) : null},
      ${outcome.score}, ${outcome.ref}, 'PENDING')`.execute(trx);

  const version = await move(trx, ctx, id, 'DRAFT', 'PENDING_VERIFICATION', 0);
  await move(trx, ctx, id, 'PENDING_VERIFICATION', outcome.status, version);

  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action: 'recipient.create',
    targetType: 'recipient',
    targetId: id,
    after: {
      status: outcome.status,
      nameCheck: outcome.enquiry,
      nameMatchScore: outcome.score,
      bankCode: input.bankCode,
      accountLast4: input.accountNumber.slice(-4),
      relationship: input.relationship,
    },
  });
  return { id, status: outcome.status, nameCheck: outcome.enquiry };
}

/**
 * POST /v1/customer/recipients. `run` opens the customer's withTenant() transaction; it is called
 * only after the name enquiry, so no database transaction waits on a provider.
 */
export async function addRecipient(
  port: NameEnquiryPort,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  input: NewRecipient,
  run: <T>(fn: (trx: Transaction<unknown>, keys: TenantKeys) => Promise<T>) => Promise<T>,
  /** P1-03 (OQ-72): spends the person's step-up token in the saving transaction; throws without one. */
  stepUp?: (trx: Transaction<unknown>) => Promise<void>,
): Promise<AddedRecipient> {
  const outcome = await verify(port, ctx, input);
  return run(async (trx, keys) => {
    // After the name check has passed: a refused name does not use up the token, and a failure
    // below rolls its spending back.
    await stepUp?.(trx);
    return save(trx, ctx, keys, meta, input, outcome);
  });
}
