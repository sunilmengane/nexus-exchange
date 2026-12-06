// story: C7-08, C11-01 · screen W03 (tracking) · 11 §3.2 (GET /v1/customer/transfers/{id}), §5 ·
// rules 4, 12 · One of the customer's own transfers as they see it: customer status only (rule 12),
// RLS keeps other customers' transfers out (rule 4).
import { AppError, customerStatusView, type Money, type TransferStatus } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { pinnedRecipient } from '../recipients';
import type { TenantKeys } from '../../security';
import { CUSTOMER_ACTIONS, type CustomerTransferView } from './create-transfer';

type Run = <T>(fn: (trx: Transaction<unknown>, keys: TenantKeys) => Promise<T>) => Promise<T>;

interface ViewRow {
  id: string;
  ref: string;
  status: TransferStatus;
  send_minor: string;
  send_currency: Money['currency'];
  receive_minor: string;
  receive_currency: Money['currency'];
  recipient_version_id: string;
  created_at: Date;
}

export async function customerTransfer(
  ctx: TenantContext,
  id: string,
  run: Run,
): Promise<CustomerTransferView> {
  if (!ctx.customerId) throw new AppError('FORBIDDEN');
  return run(async (trx, keys) => {
    const { rows } = await sql<ViewRow>`
      select id, ref, status, send_minor::text as send_minor, send_currency,
             receive_minor::text as receive_minor, receive_currency, recipient_version_id, created_at
      from transfer.transfer where id = ${id}::uuid`.execute(trx);
    const t = rows[0];
    if (!t) throw new AppError('NOT_FOUND');
    const recipient = await pinnedRecipient(trx, keys, t.recipient_version_id);
    return {
      id: t.id,
      ref: t.ref,
      customerStatus: customerStatusView(t.status),
      recipient: recipient ?? { name: '', country: '', bankName: null, accountLast4: null },
      send: { amountMinor: t.send_minor, currency: t.send_currency },
      receive: { amountMinor: t.receive_minor, currency: t.receive_currency },
      createdAt: t.created_at.toISOString(),
      actions: [...(CUSTOMER_ACTIONS[t.status] ?? [])],
    };
  });
}
