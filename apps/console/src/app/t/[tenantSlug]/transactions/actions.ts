'use server';
// story: T3-03 · screen: T02 · Releases a held transfer as the signed-in staff member. The API checks
// permission, tenant mode, the transfer's state and the Idempotency-Key; this only passes them on.
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { transfersSource } from '../../../../lib/api/transfers-source';
import type { ReleaseState } from '../../../../components/transactions/release-hold';

const input = z.object({
  transferId: z.uuid(),
  idempotencyKey: z.string().min(8).max(128),
  reason: z.string().trim().min(10).max(500),
});

export async function releaseTransfer(
  _previous: ReleaseState,
  form: FormData,
): Promise<ReleaseState> {
  const parsed = input.safeParse({
    transferId: form.get('transferId'),
    idempotencyKey: form.get('idempotencyKey'),
    reason: form.get('reason'),
  });
  if (!parsed.success) return { error: 'reason' };
  const outcome = await transfersSource().release(
    parsed.data.transferId,
    parsed.data.reason,
    parsed.data.idempotencyKey,
  );
  if (!outcome.ok) return { error: outcome.error };
  revalidatePath('/t/[tenantSlug]/transactions', 'page');
  return { error: null, released: true };
}
