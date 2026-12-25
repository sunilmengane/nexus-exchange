// story: P12-01 · 17 §2 (template variables) · rules 11, 12, 13 · What a customer message about a
// transfer may say, for the notifications worker (other modules never read transfer.*): the
// reference, the amounts and who set it up. No state, no reason, no recipient details. Workers run
// as app_platform, so the tenant is always given.
import type { CurrencyCode, Money } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';

export interface TransferNoticeFacts {
  readonly ref: string;
  /** The account that set the transfer up: the person told about it. */
  readonly accountId: string;
  readonly total: Money;
  readonly receive: Money;
}

export async function transferNoticeFacts(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
): Promise<TransferNoticeFacts | null> {
  const { rows } = await sql<{
    ref: string;
    created_by_user_id: string;
    total_minor: string;
    send_currency: CurrencyCode;
    receive_minor: string;
    receive_currency: CurrencyCode;
  }>`
    select ref, created_by_user_id, total_minor::text as total_minor, send_currency,
           receive_minor::text as receive_minor, receive_currency
    from transfer.transfer where id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid`.execute(
    trx,
  );
  const t = rows[0];
  if (!t) return null;
  return {
    ref: t.ref,
    accountId: t.created_by_user_id,
    total: { minor: BigInt(t.total_minor), currency: t.send_currency },
    receive: { minor: BigInt(t.receive_minor), currency: t.receive_currency },
  };
}
