// story: P4-01 · rules 4, 6, 13 · What payout needs to know about a transfer, with the row locked.
// The tenant filter matters: workers run as app_platform, which sees every tenant.
import type { CurrencyCode, TransferStatus } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';

export interface TransferForPayout {
  readonly status: TransferStatus;
  readonly customerId: string;
  readonly fundsReceived: boolean;
  readonly quoteId: string;
  readonly recipientVersionId: string;
  readonly receiveMinor: bigint;
  readonly receiveCurrency: CurrencyCode;
  readonly sendCurrency: CurrencyCode;
  /** What the recipient's bank shows. */
  readonly narration: string;
}

export async function transferForPayout(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
): Promise<TransferForPayout | null> {
  const { rows } = await sql<{
    status: TransferStatus;
    customer_id: string;
    funded: boolean;
    quote_id: string;
    recipient_version_id: string;
    receive: string;
    receive_currency: CurrencyCode;
    send_currency: CurrencyCode;
    narration: string;
  }>`
    select status, customer_id, funds_received_at is not null as funded, quote_id, recipient_version_id,
      receive_minor::text as receive, receive_currency, send_currency,
      coalesce(reference_for_recipient, ref) as narration
    from transfer.transfer
    where id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid for update`.execute(trx);
  const t = rows[0];
  return t
    ? {
        status: t.status,
        customerId: t.customer_id,
        fundsReceived: t.funded,
        quoteId: t.quote_id,
        recipientVersionId: t.recipient_version_id,
        receiveMinor: BigInt(t.receive),
        receiveCurrency: t.receive_currency,
        sendCurrency: t.send_currency,
        narration: t.narration,
      }
    : null;
}
