// story: T3-02 · rules 4, 11, 13 · The payout attempts of one transfer, as staff see them. Other
// modules never read payout.* themselves. Workers run as app_platform: the tenant is required.
import type { PayoutAttemptStatus } from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';

export interface AttemptRecord {
  readonly attempt: number;
  readonly partner: string;
  /** The partner's reference, or ours until they give one. */
  readonly reference: string;
  readonly status: PayoutAttemptStatus;
  /** The partner's own words when it refused. */
  readonly partnerMessage: string | null;
  readonly at: Date;
  /** When it became unknown, if it did (BR-TR-24). */
  readonly pendingSince: Date | null;
}

/**
 * OQ-88 g, final review I-3: whether a reference of the transfer replaced after "not found" is still
 * watched for a late payment (payout.late_watch_hours). No refund goes out meanwhile: a late payment
 * and a refund would pay twice. Asked through a database function because customers cannot read
 * payout attempts (rule 12); it answers for the session's own tenant only.
 */
export async function replacedWatchRunning(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
): Promise<boolean> {
  const { rows } = await sql<{ running: boolean }>`
    select payout.replaced_watch_running(${tenantId}::uuid, ${transferId}::uuid) as running`.execute(
    trx,
  );
  return rows[0]?.running !== false;
}

export async function transferAttempts(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
): Promise<AttemptRecord[]> {
  const { rows } = await sql<AttemptRecord>`
    select attempt_no as attempt, partner, coalesce(partner_ref, payout_ref) as reference, status,
           failure_message as "partnerMessage", coalesce(submitted_at, created_at) as at,
           pending_since as "pendingSince"
    from payout.payout_attempt
    where transfer_id = ${transferId}::uuid and tenant_id = ${tenantId}::uuid
    order by attempt_no`.execute(trx);
  return rows;
}
