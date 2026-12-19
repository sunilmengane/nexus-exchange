// story: P4-01 · rules 4, 6, 13 · What FX booking needs to know about a transfer, with the row
// locked. The tenant filter matters: workers run as app_platform, which sees every tenant.
import type { CurrencyCode, TransferStatus } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';

export interface TransferForFx {
  readonly status: TransferStatus;
  readonly fundsReceived: boolean;
  readonly quoteId: string;
  readonly totalMinor: bigint;
  readonly sendCurrency: CurrencyCode;
  readonly receiveMinor: bigint;
  readonly receiveCurrency: CurrencyCode;
}

export async function transferForFx(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
): Promise<TransferForFx | null> {
  const { rows } = await sql<{
    status: TransferStatus;
    funded: boolean;
    quote_id: string;
    total: string;
    send_currency: CurrencyCode;
    receive: string;
    receive_currency: CurrencyCode;
  }>`
    select status, funds_received_at is not null as funded, quote_id, total_minor::text as total,
      send_currency, receive_minor::text as receive, receive_currency
    from transfer.transfer
    where id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid for update`.execute(trx);
  const t = rows[0];
  return t
    ? {
        status: t.status,
        fundsReceived: t.funded,
        quoteId: t.quote_id,
        totalMinor: BigInt(t.total),
        sendCurrency: t.send_currency,
        receiveMinor: BigInt(t.receive),
        receiveCurrency: t.receive_currency,
      }
    : null;
}
