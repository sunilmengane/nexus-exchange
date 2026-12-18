// story: C4-03, C4-11 · screen B02 · 11 §3 (/me/business/{id}/people) · BR-KYB-09 · rules 5, 9, 11, 12
// Directors and owners of a business application:
//   - the business adds owners of 25% or more the registry does not list, and gives each person's
//     email for their own link; registry people stay (BR-KYB-08), only added ones can be removed;
//   - each person verifies their own ID through their own link (BR-KYB-09): a random one-time token,
//     only its SHA-256 stored, sent by email through the email port (rule 9). The applicant never
//     sees the token, so they cannot verify someone else. A resend replaces the token.
// Only while the application can be edited (DRAFT or INFO_REQUESTED, customerKybView.editable).
import { AppError, customerKybView, isOwnershipPct, type KybApplicationStatus } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { createHash, randomBytes } from 'node:crypto';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import type { EmailPort } from '../integrations';
import { tenantBrandName } from '../tenancy';
import { decryptField, encryptField, type TenantKeys } from '../../security';
import { BUSINESS_PARTY_FIELD } from './business-onboarding';

/** A person's link may be sent again after this long (no flooding someone's inbox). */
export const INVITE_RESEND_AFTER_MS = 10 * 60_000;

/** Refuses unless the business may still change its application (DRAFT or INFO_REQUESTED). */
export async function assertEditable(trx: Transaction<unknown>, businessId: string): Promise<void> {
  const { rows } = await sql<{ status: KybApplicationStatus }>`
    select status from customer.business_application
    where business_customer_id = ${businessId} for update`.execute(trx);
  const status = rows[0]?.status;
  if (!status) throw new AppError('NOT_FOUND');
  if (!customerKybView(status).editable) throw new AppError('INVALID_STATE_TRANSITION');
}

export interface NewPerson {
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string | null;
  readonly nationality: string | null;
  readonly ownershipPct: string;
}

/** POST /v1/me/business/{id}/people: an owner of 25% or more the registry does not list. */
export async function addPerson(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  keys: TenantKeys,
  meta: AuditRequestMeta,
  businessId: string,
  person: NewPerson,
): Promise<{ id: string }> {
  if (!isOwnershipPct(person.ownershipPct)) {
    throw new AppError('VALIDATION_FAILED', {
      fields: [{ path: 'ownershipPct', code: 'INVALID' }],
    });
  }
  await assertEditable(trx, businessId);
  const { rows } = await sql<{ id: string }>`
    insert into customer.business_party (tenant_id, business_customer_id, first_name, last_name,
      nationality, email, is_director, ownership_pct, source)
    values (${ctx.tenantId}, ${businessId},
      ${encryptField(keys, BUSINESS_PARTY_FIELD.firstName, person.firstName)},
      ${encryptField(keys, BUSINESS_PARTY_FIELD.lastName, person.lastName)},
      ${person.nationality},
      ${person.email ? encryptField(keys, BUSINESS_PARTY_FIELD.email, person.email) : null},
      false, ${person.ownershipPct}, 'BUSINESS')
    returning id`.execute(trx);
  const id = rows[0]?.id;
  if (!id) throw new AppError('INTERNAL_ERROR');
  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action: 'business.person.add',
    targetType: 'business_party',
    targetId: id,
    after: { ownershipPct: person.ownershipPct, hasEmail: person.email !== null },
  });
  return { id };
}

export interface PersonChange {
  readonly email?: string | null;
  /** Only for people the business added; registry ownership is read-only (BR-KYB-08). */
  readonly ownershipPct?: string;
}

/** PATCH /v1/me/business/{id}/people/{personId}. */
export async function updatePerson(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  keys: TenantKeys,
  meta: AuditRequestMeta,
  businessId: string,
  personId: string,
  change: PersonChange,
): Promise<void> {
  await assertEditable(trx, businessId);
  const { rows } = await sql<{ source: string; verification: string }>`
    select source, verification from customer.business_party
    where id = ${personId} and business_customer_id = ${businessId} and removed_at is null
    for update`.execute(trx);
  const party = rows[0];
  if (!party) throw new AppError('NOT_FOUND');
  if (change.ownershipPct !== undefined) {
    if (party.source === 'REGISTRY') {
      throw new AppError('VALIDATION_FAILED', {
        fields: [{ path: 'ownershipPct', code: 'FROM_REGISTRY' }],
      });
    }
    if (!isOwnershipPct(change.ownershipPct)) {
      throw new AppError('VALIDATION_FAILED', {
        fields: [{ path: 'ownershipPct', code: 'INVALID' }],
      });
    }
  }
  // A verified person's email no longer matters; changing it is refused so links stay with them.
  if (change.email !== undefined && party.verification === 'VERIFIED') {
    throw new AppError('INVALID_STATE_TRANSITION');
  }
  await sql`
    update customer.business_party set
      email = ${
        change.email === undefined
          ? sql`email`
          : change.email === null
            ? null
            : encryptField(keys, BUSINESS_PARTY_FIELD.email, change.email)
      },
      ownership_pct = ${change.ownershipPct === undefined ? sql`ownership_pct` : change.ownershipPct},
      version = version + 1
    where id = ${personId}`.execute(trx);
  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action: 'business.person.update',
    targetType: 'business_party',
    targetId: personId,
    after: {
      ...(change.ownershipPct === undefined ? {} : { ownershipPct: change.ownershipPct }),
      ...(change.email === undefined ? {} : { emailChanged: true }),
    },
  });
}

/** DELETE /v1/me/business/{id}/people/{personId}: only people the business added. */
export async function removePerson(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  businessId: string,
  personId: string,
): Promise<void> {
  await assertEditable(trx, businessId);
  const { rows } = await sql<{ id: string }>`
    update customer.business_party set removed_at = now(), invite_token_hash = null,
      version = version + 1
    where id = ${personId} and business_customer_id = ${businessId} and removed_at is null
      and source = 'BUSINESS'
    returning id`.execute(trx);
  if (!rows[0]) throw new AppError('NOT_FOUND');
  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action: 'business.person.remove',
    targetType: 'business_party',
    targetId: personId,
  });
}

export const inviteTokenHash = (token: string) =>
  createHash('sha256').update(token, 'utf8').digest('hex');

export interface InviteDeps {
  readonly email: EmailPort;
  /** The customer website's base URL, e.g. https://app.brand.example (no trailing slash). */
  readonly webUrl: string;
}

/**
 * POST /v1/me/business/{id}/people/{personId}/invite. The token and its hash are written in the
 * business's transaction; the email is sent after it commits (`run` returns), so no transaction
 * waits on the provider. A failed send can simply be retried by the business (resend).
 */
export async function invitePerson(
  deps: InviteDeps,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  businessId: string,
  personId: string,
  run: <T>(fn: (trx: Transaction<unknown>, keys: TenantKeys) => Promise<T>) => Promise<T>,
  now: Date = new Date(),
): Promise<void> {
  const token = randomBytes(32).toString('base64url');
  const message = await run(async (trx, keys) => {
    await assertEditable(trx, businessId);
    const { rows } = await sql<{
      first_name: string;
      email: string | null;
      verification: string;
      invited_at: Date | null;
      is_applicant: boolean;
      legal_name: string;
    }>`
      select p.first_name, p.email, p.verification, p.invited_at, p.is_applicant, b.legal_name
      from customer.business_party p join customer.business b on b.customer_id = p.business_customer_id
      where p.id = ${personId} and p.business_customer_id = ${businessId} and p.removed_at is null
      for update of p`.execute(trx);
    const party = rows[0];
    if (!party) throw new AppError('NOT_FOUND');
    if (party.verification === 'VERIFIED') throw new AppError('INVALID_STATE_TRANSITION');
    if (!party.email) {
      throw new AppError('VALIDATION_FAILED', { fields: [{ path: 'email', code: 'REQUIRED' }] });
    }
    if (party.invited_at && now.getTime() - party.invited_at.getTime() < INVITE_RESEND_AFTER_MS) {
      throw new AppError('RATE_LIMITED');
    }
    await sql`
      update customer.business_party set invite_token_hash = ${inviteTokenHash(token)},
        invited_at = ${now}, verification = case when verification = 'NOT_STARTED' then 'INVITED' else verification end,
        version = version + 1
      where id = ${personId}`.execute(trx);
    await sql`
      insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
      values (${ctx.tenantId}, 'business_party', ${personId}, 'kyb.person_invited',
              ${JSON.stringify({ businessId, personId })}::jsonb)`.execute(trx);
    await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
      action: 'business.person.invite',
      targetType: 'business_party',
      targetId: personId,
    });
    return {
      to: decryptField(keys, BUSINESS_PARTY_FIELD.email, party.email),
      firstName: decryptField(keys, BUSINESS_PARTY_FIELD.firstName, party.first_name),
      company: party.legal_name,
      brand: (await tenantBrandName(trx, ctx.tenantId)) ?? 'Nexus Exchange',
    };
  });
  await deps.email.send({
    to: message.to,
    fromName: message.brand,
    subject: `Please verify your ID for ${message.company}`,
    text:
      `Hello ${message.firstName},\n\n${message.company} is opening a business account with ` +
      `${message.brand}. As a director or owner, you need to verify your own ID. It takes about ` +
      `5 minutes:\n\n${deps.webUrl}/business/verify#${token}\n\nThis link is only for you. ` +
      `Nobody from ${message.brand} will ask you for a password or code.`,
    tag: 'kyb.person_invite',
    reference: `kyb-invite-${personId}-${now.getTime()}`,
  });
}
