// story: P8-01 · rules 4, 6, 13 · What screening needs to know about a transfer, with the row
// locked so two workers cannot record two results. The tenant filter matters: workers run as
// app_platform, which sees every tenant.
import type { TransferStatus } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';

export interface TransferForScreening {
  readonly status: TransferStatus;
  readonly customerId: string;
  readonly recipientVersionId: string;
  readonly ref: string;
}

export async function transferForScreening(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
): Promise<TransferForScreening | null> {
  const { rows } = await sql<{
    status: TransferStatus;
    customer_id: string;
    recipient_version_id: string;
    ref: string;
  }>`
    select status, customer_id, recipient_version_id, ref from transfer.transfer
    where id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid for update`.execute(trx);
  const t = rows[0];
  return t
    ? {
        status: t.status,
        customerId: t.customer_id,
        recipientVersionId: t.recipient_version_id,
        ref: t.ref,
      }
    : null;
}
