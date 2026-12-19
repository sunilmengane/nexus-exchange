// story: C8-02 · screens M24, W06 · 11 §3 (GET/DELETE /v1/customer/cards) · BR-PI-09 · rules 4, 11
// A customer's saved cards: only what BR-PI-09 allows ever leaves the table (brand, last4, expiry,
// funding). The acquirer token stays encrypted and server-side. Removing a card is a soft delete.
import { AppError } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import type { CardDetails } from '../integrations';
import { decryptField, encryptField, type TenantKeys } from '../../security';

export const CARD_FIELD = { token: 'card_token', payerName: 'payment_payer_name' } as const;

export interface SavedCard {
  readonly id: string;
  readonly brand: string;
  readonly last4: string;
  readonly expMonth: number;
  readonly expYear: number;
  readonly funding: string;
}

interface CardRow {
  id: string;
  brand: string;
  last4: string;
  exp_month: number;
  exp_year: number;
  funding: string;
  fingerprint: string;
  token: string;
  provider: string;
}

const view = (r: CardRow): SavedCard => ({
  id: r.id,
  brand: r.brand,
  last4: r.last4,
  expMonth: r.exp_month,
  expYear: r.exp_year,
  funding: r.funding,
});

/** The signed-in customer's saved cards for one acquirer, most recently used first (RLS: own only). */
export async function listCards(trx: Transaction<unknown>, provider: string): Promise<SavedCard[]> {
  const { rows } = await sql<CardRow>`
    select id, brand, last4, exp_month, exp_year, funding, fingerprint, token, provider
    from payment.card_token
    where deleted_at is null and provider = ${provider}
    order by coalesce(last_used_at, created_at) desc`.execute(trx);
  return rows.map(view);
}

export interface StoredCard {
  readonly id: string;
  readonly token: string;
  readonly details: CardDetails;
}

/** A saved card with its decrypted token, for a payment. NOT_FOUND when deleted or someone else's. */
export async function loadCard(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  provider: string,
  id: string,
): Promise<StoredCard> {
  const { rows } = await sql<CardRow>`
    select id, brand, last4, exp_month, exp_year, funding, fingerprint, token, provider
    from payment.card_token
    where id = ${id}::uuid and deleted_at is null and provider = ${provider}`.execute(trx);
  const r = rows[0];
  if (!r) throw new AppError('NOT_FOUND');
  return {
    id: r.id,
    token: decryptField(keys, CARD_FIELD.token, r.token),
    details: {
      brand: r.brand,
      last4: r.last4,
      expMonth: r.exp_month,
      expYear: r.exp_year,
      funding: r.funding as CardDetails['funding'],
      issuerCountry: null,
      fingerprint: r.fingerprint,
      cardholderName: null,
    },
  };
}

/** Saves a card (or refreshes the saved one with the same fingerprint) and returns its id. */
export async function saveCard(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  keys: TenantKeys,
  provider: string,
  token: string,
  d: CardDetails,
): Promise<string> {
  if (!ctx.customerId) throw new AppError('FORBIDDEN');
  const { rows } = await sql<{ id: string }>`
    insert into payment.card_token (tenant_id, customer_id, provider, token, fingerprint, brand,
      last4, exp_month, exp_year, funding, bin_country, last_used_at)
    values (${ctx.tenantId}, ${ctx.customerId}, ${provider},
      ${encryptField(keys, CARD_FIELD.token, token)}, ${d.fingerprint}, ${d.brand}, ${d.last4},
      ${d.expMonth}, ${d.expYear}, ${d.funding}, ${d.issuerCountry}, now())
    on conflict (customer_id, provider, fingerprint) where deleted_at is null
    do update set token = excluded.token, exp_month = excluded.exp_month,
      exp_year = excluded.exp_year, funding = excluded.funding, last_used_at = now()
    returning id`.execute(trx);
  const id = rows[0]?.id;
  if (!id) throw new AppError('INTERNAL_ERROR');
  return id;
}

/** DELETE /v1/customer/cards/{id}: soft delete, audited. NOT_FOUND when already gone. */
export async function deleteCard(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  id: string,
): Promise<void> {
  const { rows } = await sql<{ last4: string; brand: string }>`
    update payment.card_token set deleted_at = now()
    where id = ${id}::uuid and deleted_at is null returning last4, brand`.execute(trx);
  const card = rows[0];
  if (!card) throw new AppError('NOT_FOUND');
  await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
    action: 'card.delete',
    targetType: 'card_token',
    targetId: id,
    before: { brand: card.brand, last4: card.last4 },
  });
}
