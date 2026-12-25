'use server';
// story: P8-03 · screen: S10 · Decides, assigns or re-screens a case as the signed-in person. The API
// checks that they are the MLRO, the case's state and the reason; this only passes them on.
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import type { CaseFormState } from '../../../../components/compliance/case-actions';
import { CASE_ACTIONS, complianceSource } from '../../../../lib/api/compliance-source';

const input = z.object({
  caseId: z.uuid(),
  action: z.enum(CASE_ACTIONS),
  reason: z.string().trim().max(500).default(''),
});

export async function runCaseAction(
  _previous: CaseFormState,
  form: FormData,
): Promise<CaseFormState> {
  const parsed = input.safeParse({
    caseId: form.get('caseId'),
    action: form.get('action'),
    reason: form.get('reason') ?? '',
  });
  if (!parsed.success) return { error: 'generic', done: null };
  const { caseId, action, reason } = parsed.data;
  const source = complianceSource();
  let outcome;
  if (action === 'ASSIGN') outcome = await source.assign(caseId);
  else if (action === 'RESCREEN') outcome = await source.rescreen(caseId);
  else if (reason.length < 10) return { error: 'reason', done: null };
  else outcome = await source.decide(caseId, action, reason);
  if (!outcome.ok) return { error: outcome.error, done: null };
  revalidatePath('/admin/compliance/queues');
  return { error: null, done: action === 'RESCREEN' ? 'rescreened' : 'done' };
}
