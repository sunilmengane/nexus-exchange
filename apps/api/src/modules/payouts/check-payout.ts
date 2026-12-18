// story: P4-01 · 07 §0, §3 · 10 §3 P-06, P-07 · BR-TR-24, BR-FX-06 · rules 1, 2, 3, 6, 7
// What the partner says about a payout, and what that does to the attempt and the ledger: success
// posts the payout and recognises revenue (P-06), a definitive failure releases the reservation
// (P-07), and anything the partner cannot say leaves it waiting, never sent again.
import {
  canTransitionPayoutAttempt,
  payoutAttemptTransition,
  type AccountTemplate,
  type CurrencyCode,
  type EntrySide,
  type JournalLine,
  type PayoutAttemptStatus,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import type { PayoutPort } from '../integrations';
import { LedgerService } from '../ledger';
import { auditAttempt, type PayoutAttempt, type PayoutOutcome } from './attempt';

/**
 * Asks by our reference, outside any transaction. UNKNOWN when the partner cannot say or does not
 * know the reference (07 §0: neither is permission to submit again), and when the attempt was made
 * with a partner other than the one configured now: its answer would be about something else.
 */
export async function askStatus(port: PayoutPort, attempt: PayoutAttempt): Promise<PayoutOutcome> {
  if (port.partner !== attempt.partner) return 'UNKNOWN';
  try {
    const status = await port.getStatus(attempt.payoutRef);
    if (status === 'PENDING') return 'ACCEPTED';
    return status === 'SUCCEEDED' || status === 'FAILED' ? status : 'UNKNOWN';
  } catch {
    return 'UNKNOWN';
  }
}

/** BR-TR-24: 1, 2, 5, 10, 30, 60 minutes, then hourly. */
const BACKOFF_SECONDS = [60, 120, 300, 600, 1800, 3600] as const;
/** An accepted payout is asked about at the partner's own pace this many times first. */
const PROMPT_CHECKS = 6;
export const ESCALATE_AFTER_MS = 2 * 3_600_000;
export const STOP_AFTER_MS = 72 * 3_600_000;

export function nextCheckSeconds(
  status: PayoutAttemptStatus,
  checksDone: number,
  promptSeconds: number,
): number {
  let step = checksDone;
  if (status === 'SUBMITTED') {
    if (checksDone < PROMPT_CHECKS) return promptSeconds;
    step = checksDone - PROMPT_CHECKS;
  }
  return BACKOFF_SECONDS[Math.min(step, BACKOFF_SECONDS.length - 1)] ?? 3600;
}

/** Moves the attempt if 07 §3 allows it; returns it as it stands afterwards. */
export async function moveAttempt(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  attempt: PayoutAttempt,
  to: PayoutAttemptStatus,
  partnerRef?: string,
): Promise<PayoutAttempt> {
  if (!canTransitionPayoutAttempt(attempt.status, to)) return attempt;
  const move = payoutAttemptTransition(attempt.status, to);
  await sql`
    update payout.payout_attempt set status = ${move.to},
      partner_ref = coalesce(${partnerRef ?? null}, partner_ref),
      failure_code = case when ${move.to} = 'FAILED' then 'PARTNER_REJECTED' else failure_code end,
      submitted_at = case when ${move.to} = 'SUBMITTED' then now() else submitted_at end,
      confirmed_at = case when ${move.to} in ('SUCCEEDED', 'FAILED') then now()
        else confirmed_at end
    where id = ${attempt.id}::uuid`.execute(trx);
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${ctx.tenantId}, 'payout_attempt', ${attempt.id}, ${move.outboxEvent},
            ${JSON.stringify({ attemptId: attempt.id, from: move.from, to: move.to })}::jsonb)`.execute(
    trx,
  );
  await auditAttempt(trx, ctx, attempt.id, move.outboxEvent, move.to);
  return { ...attempt, status: move.to };
}

/** Counts a status check; the next queued message carries the new number. */
export async function markPolled(trx: Transaction<unknown>, attemptId: string): Promise<void> {
  await sql`update payout.payout_attempt set poll_count = poll_count + 1, last_polled_at = now()
    where id = ${attemptId}::uuid`.execute(trx);
}

const holdsOf = (a: PayoutAttempt) => [a.holdId, ...(a.feeHoldId ? [a.feeHoldId] : [])];

/** P-07: the reservation goes back to the prefund; what is owed to the recipient stays. */
export async function releaseReservation(
  trx: Transaction<unknown>,
  attempt: PayoutAttempt,
): Promise<void> {
  for (const id of holdsOf(attempt)) await LedgerService.releasePlatformHold(trx, id);
}

/** The deferred revenue of one transfer and who it belongs to, in the send currency. */
export interface RevenueSplit {
  readonly currency: CurrencyCode;
  readonly costRecoveryMinor: bigint;
  readonly clientFeeMinor: bigint;
  readonly clientFxMinor: bigint;
  readonly tenantCommissionMinor: bigint;
}

/** P-06: the reservation is captured, the partner fee paid and the revenue recognised. */
export async function postPayout(
  trx: Transaction<unknown>,
  attempt: PayoutAttempt,
  revenue: RevenueSplit,
): Promise<void> {
  const { tenantId, transferId, partner, amount, feeMinor } = attempt;
  const tenant = { tenantId };
  const lines: JournalLine[] = [];
  const line = async (
    template: AccountTemplate,
    side: EntrySide,
    amountMinor: bigint,
    currency: CurrencyCode,
    dims: { tenantId?: string; partner?: string } = {},
  ) => {
    if (amountMinor === 0n) return;
    lines.push({
      account: await LedgerService.resolvePlatformAccount(trx, template, { currency, ...dims }),
      side,
      amountMinor,
      currency,
    });
  };
  const owed = amount.currency;
  await line('PAYOUT_PAYABLE', 'DEBIT', amount.minor, owed, tenant);
  await line('PAYOUT_PREFUND', 'CREDIT', amount.minor, owed, { partner });
  await line('EXP_PAYOUT_FEES', 'DEBIT', feeMinor, owed);
  await line('PAYOUT_PREFUND', 'CREDIT', feeMinor, owed, { partner });

  const { currency, costRecoveryMinor, clientFeeMinor, clientFxMinor } = revenue;
  const commission = revenue.tenantCommissionMinor;
  const deferred = costRecoveryMinor + clientFeeMinor + clientFxMinor + commission;
  await line('DEFERRED_REVENUE', 'DEBIT', deferred, currency, tenant);
  await line('REV_COST_RECOVERY', 'CREDIT', costRecoveryMinor, currency);
  await line('REV_CLIENT_FEE', 'CREDIT', clientFeeMinor, currency);
  await line('REV_CLIENT_FX', 'CREDIT', clientFxMinor, currency);
  await line('TENANT_COMMISSION_PAYABLE', 'CREDIT', commission, currency, tenant);

  await LedgerService.postPlatform(trx, {
    idempotencyKey: `PAYOUT_COMPLETED:${transferId}`,
    eventType: 'PAYOUT_COMPLETED',
    tenantId,
    reference: { type: 'transfer', id: transferId },
    captureHoldIds: holdsOf(attempt),
    lines,
  });
}
