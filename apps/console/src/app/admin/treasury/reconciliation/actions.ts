'use server';
// story: P13-02 · screen: S11 · Posts an unexplained incoming statement line to suspense as the
// signed-in person. The API checks the permission, the break's state and the reason; this only
// passes them on.
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import type { SuspenseState } from '../../../../components/admin/post-to-suspense';
import { reconSource } from '../../../../lib/api/recon-source';

const input = z.object({
  breakId: z.uuid(),
  reason: z.string().trim().min(10).max(500),
  // I-B: the person has checked that the unmatched ledger entry is not this money.
  override: z.literal('true').optional(),
});

export async function postToSuspense(
  _previous: SuspenseState,
  form: FormData,
): Promise<SuspenseState> {
  const parsed = input.safeParse({
    breakId: form.get('breakId'),
    reason: form.get('reason'),
    override: form.get('override') ?? undefined,
  });
  if (!parsed.success) return { error: 'reason' };
  const outcome = await reconSource().postToSuspense(
    parsed.data.breakId,
    parsed.data.reason,
    parsed.data.override === 'true',
  );
  if (!outcome.ok) return { error: outcome.error };
  revalidatePath('/admin/treasury/reconciliation');
  return { error: null, posted: true };
}
