// story: P4-03 · 07 §1.3 · BR-TR-10, BR-TR-13 · rule 3 · Sets the timers of a transfer from its own
// outbox events, so each timer is queued only if the change that needs it committed:
//   create (awaiting payment)          -> PAYMENT_TIMEOUT at the transfer's expiry time
//   funds settled / wallet debited / new rate accepted -> TAKING_LONGER, `transfer.taking_longer_hours` later
//   funds settled into REQUOTE_REQUIRED, funds short -> DECISION_TIMEOUT, `transfer.decision_timeout_hours` later
// Each timer is set for the state it expects; the handler checks it (transfer-timer.ts).
import type { SettingKey } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';
import { scheduleTimer } from '../jobs';

export interface TimerEvent {
  readonly event_type: string;
  readonly tenant_id: string | null;
  readonly aggregate_id: string;
  readonly payload: Record<string, unknown>;
  readonly created_at: string;
}

export type HoursSetting = (
  trx: Transaction<unknown>,
  key: Extract<SettingKey, 'transfer.decision_timeout_hours' | 'transfer.taking_longer_hours'>,
) => Promise<number>;

const later = (from: string, hours: number) =>
  new Date(new Date(from).getTime() + hours * 3_600_000);

export async function scheduleTransferTimers(
  trx: Transaction<unknown>,
  event: TimerEvent,
  hours: HoursSetting,
): Promise<void> {
  const tenantId = event.tenant_id;
  if (!tenantId) return;
  const transferId = event.aggregate_id;
  const to = event.payload['to'];
  switch (event.event_type) {
    case 'transfer.create': {
      if (to !== 'AWAITING_PAYMENT') return; // a transfer waiting for approval has no payment clock
      const { rows } = await sql<{ expires_at: Date }>`
        select expires_at from transfer.transfer
        where id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid`.execute(trx);
      const runAt = rows[0]?.expires_at;
      if (!runAt) return;
      await scheduleTimer(trx, {
        transferId,
        tenantId,
        kind: 'PAYMENT_TIMEOUT',
        runAt: new Date(runAt),
        status: 'AWAITING_PAYMENT',
      });
      return;
    }
    case 'transfer.funds_settled':
    case 'transfer.requote_accepted': // BR-TR-12: the customer took the new rate, funds are now received
    case 'transfer.wallet_debited': {
      if (to === 'REQUOTE_REQUIRED') {
        return scheduleTimer(trx, {
          transferId,
          tenantId,
          kind: 'DECISION_TIMEOUT',
          runAt: later(event.created_at, await hours(trx, 'transfer.decision_timeout_hours')),
          status: 'REQUOTE_REQUIRED',
        });
      }
      if (to !== 'FUNDS_RECEIVED') return;
      return scheduleTimer(trx, {
        transferId,
        tenantId,
        kind: 'TAKING_LONGER',
        runAt: later(event.created_at, await hours(trx, 'transfer.taking_longer_hours')),
      });
    }
    case 'transfer.funds_short':
      return scheduleTimer(trx, {
        transferId,
        tenantId,
        kind: 'DECISION_TIMEOUT',
        runAt: later(event.created_at, await hours(trx, 'transfer.decision_timeout_hours')),
        status: 'AWAITING_TOP_UP',
      });
    default:
      return;
  }
}
