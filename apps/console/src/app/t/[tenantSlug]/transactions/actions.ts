'use server';
// story: T3-03, P8-03 · screen: T02 · Releases a held transfer, or hands its review on, as the
// signed-in staff member. The API checks permission, tenant mode, the transfer's state and the
// Idempotency-Key; this only passes them on.
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import type { StepUpResult } from '@nexus/web-auth/step-up-result';
import { transfersSource } from '../../../../lib/api/transfers-source';
import type { ReleaseState } from '../../../../components/transactions/release-hold';
import type { RefundState } from '../../../../components/transactions/refund-transfer';
import type { PayoutActionState } from '../../../../components/transactions/payout-action';
import type { EscalateState } from '../../../../components/transactions/escalate-hold';

const input = z.object({
  transferId: z.uuid(),
  idempotencyKey: z.string().min(8).max(128),
  reason: z.string().trim().min(10).max(500),
  // 🔐 (OQ-80): set on the repeat after the staff member entered the emailed code.
  stepUpToken: z.string().max(128).optional(),
});

export async function releaseTransfer(
  _previous: ReleaseState,
  form: FormData,
): Promise<ReleaseState> {
  const parsed = input.safeParse({
    transferId: form.get('transferId'),
    idempotencyKey: form.get('idempotencyKey'),
    reason: form.get('reason'),
    stepUpToken: form.get('stepUpToken') || undefined,
  });
  if (!parsed.success) return { error: 'reason' };
  const outcome = await transfersSource().release(
    parsed.data.transferId,
    parsed.data.reason,
    parsed.data.idempotencyKey,
    parsed.data.stepUpToken,
  );
  if (!outcome.ok) {
    return outcome.error === 'stepUp'
      ? { error: 'stepUp', challengeId: outcome.challengeId }
      : { error: outcome.error };
  }
  revalidatePath('/t/[tenantSlug]/transactions', 'page');
  return { error: null, released: true };
}

/** Hands the review of a hold on (P8-03, EC-CO-06). Not 🔐: the transfer stays on hold. */
export async function escalateTransfer(
  _previous: EscalateState,
  form: FormData,
): Promise<EscalateState> {
  const parsed = input.safeParse({
    transferId: form.get('transferId'),
    idempotencyKey: form.get('idempotencyKey'),
    reason: form.get('reason'),
  });
  if (!parsed.success) return { error: 'reason' };
  const outcome = await transfersSource().escalate(
    parsed.data.transferId,
    parsed.data.reason,
    parsed.data.idempotencyKey,
  );
  if (!outcome.ok) return { error: outcome.error };
  revalidatePath('/t/[tenantSlug]/transactions', 'page');
  return { error: null, escalated: true };
}

/** Checks the code that was emailed to the signed-in staff member for a release (OQ-80). */
export async function verifyReleaseCode(challengeId: string, code: string): Promise<StepUpResult> {
  if (!z.uuid().safeParse(challengeId).success || !/^\d{6}$/.test(code)) {
    return { kind: 'wrong', remaining: null };
  }
  return transfersSource().verifyStepUp(challengeId, code);
}

/** Starts a full refund as the signed-in staff member (T3-05). The API decides everything. */
export async function refundTransfer(_previous: RefundState, form: FormData): Promise<RefundState> {
  const parsed = input.safeParse({
    transferId: form.get('transferId'),
    idempotencyKey: form.get('idempotencyKey'),
    reason: form.get('reason'),
    stepUpToken: form.get('stepUpToken') || undefined,
  });
  if (!parsed.success) return { error: 'reason' };
  const outcome = await transfersSource().refund(
    parsed.data.transferId,
    parsed.data.reason,
    parsed.data.idempotencyKey,
    parsed.data.stepUpToken,
  );
  if (!outcome.ok) {
    return outcome.error === 'stepUp'
      ? { error: 'stepUp', challengeId: outcome.challengeId }
      : { error: outcome.error };
  }
  revalidatePath('/t/[tenantSlug]/transactions', 'page');
  return { error: null, refunded: true };
}

/** The API path of each payout action the panel offers (P4-04). */
const PAYOUT_PATHS = {
  RETRY_PAYOUT: 'retry-payout',
  REBOOK_FX: 'rebook-fx',
  PAYOUT_NOT_FOUND: 'payout-not-found',
} as const;

/** P4-04: an Ops action on a payout or a currency purchase. The API decides everything. */
export async function payoutTransferAction(
  _previous: PayoutActionState,
  form: FormData,
): Promise<PayoutActionState> {
  const parsed = input
    .extend({ kind: z.enum(['RETRY_PAYOUT', 'REBOOK_FX', 'PAYOUT_NOT_FOUND']) })
    .safeParse({
      transferId: form.get('transferId'),
      kind: form.get('kind'),
      idempotencyKey: form.get('idempotencyKey'),
      reason: form.get('reason'),
      stepUpToken: form.get('stepUpToken') || undefined,
    });
  if (!parsed.success) return { error: 'reason' };
  const outcome = await transfersSource().payoutAction(
    parsed.data.transferId,
    PAYOUT_PATHS[parsed.data.kind],
    parsed.data.reason,
    parsed.data.idempotencyKey,
    parsed.data.stepUpToken,
  );
  if (!outcome.ok) {
    return outcome.error === 'stepUp'
      ? { error: 'stepUp', challengeId: outcome.challengeId }
      : { error: outcome.error };
  }
  revalidatePath('/t/[tenantSlug]/transactions', 'page');
  return { error: null, done: true };
}
