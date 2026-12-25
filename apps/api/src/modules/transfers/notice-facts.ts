// story: P12-01 · 17 §2 (template variables) · rules 11, 12, 13 · What a customer message about a
// transfer may say, for the notifications worker (other modules never read transfer.*): the
// reference, the amounts, who set it up and whether it is still on its way (the one fact "taking
// longer" needs, the same for held and frozen, rule 12). No state, no reason, no recipient details. Workers run
// as app_platform, so the tenant is always given.
import { isOnItsWay, type CurrencyCode, type Money, type TransferStatus } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';

export interface TransferNoticeFacts {
  readonly ref: string;
  /** The account that set the transfer up: the person told about it. */
  readonly accountId: string;
  readonly total: Money;
  readonly receive: Money;
  /** Still on its way (packages/core isOnItsWay), read when the message is about to go out. */
  readonly onItsWay: boolean;
}

export async function transferNoticeFacts(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
): Promise<TransferNoticeFacts | null> {
  const { rows } = await sql<{
    ref: string;
    status: TransferStatus;
    created_by_user_id: string;
    total_minor: string;
    send_currency: CurrencyCode;
    receive_minor: string;
    receive_currency: CurrencyCode;
  }>`
    select ref, status, created_by_user_id, total_minor::text as total_minor, send_currency,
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
    onItsWay: isOnItsWay(t.status),
  };
}
