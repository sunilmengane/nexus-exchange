// story: P4-01 · rules 3, 11 · What the two halves of a payout share: the attempt as code sees it,
// the partner's answer, and the audit event of an attempt move.
import type { Money, PayoutAttemptStatus } from '@nexus/core';
import type { TenantContext, Transaction } from '@nexus/db';
import { recordAudit, type AuditDb } from '../audit';

export interface PayoutAttempt {
  readonly id: string;
  readonly tenantId: string;
  readonly transferId: string;
  readonly attemptNo: number;
  readonly partner: string;
  readonly payoutRef: string;
  readonly status: PayoutAttemptStatus;
  readonly amount: Money;
  readonly feeMinor: bigint;
  readonly holdId: string;
  readonly feeHoldId: string | null;
  readonly pollCount: number;
  /** When it became unknown (PENDING_CONFIRMATION): the clock of BR-TR-24 runs from here. */
  readonly pendingSince: Date | null;
  /** The status checks already made when it became unknown. */
  readonly pollsAtPending: number;
  /** Why it failed (FAILED only): PARTNER_REJECTED, or PARTNER_NOT_FOUND once replaced. */
  readonly failureCode?: string | null;
  /** When it ended (SUCCEEDED or FAILED). */
  readonly endedAt?: Date | null;
  readonly createdAt: Date;
}

/** ACCEPTED: the partner has it and has not finished. RETURNED: it was paid, then sent back. */
export type PayoutOutcome = 'ACCEPTED' | 'UNKNOWN' | 'SUCCEEDED' | 'FAILED' | 'RETURNED';

export async function auditAttempt(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  attemptId: string,
  action: string,
  status: PayoutAttemptStatus,
): Promise<void> {
  await recordAudit(
    trx as Transaction<AuditDb>,
    ctx,
    { requestId: 'payout', ip: null, userAgent: null },
    { action, targetType: 'payout_attempt', targetId: attemptId, after: { status } },
  );
}
