// story: P1-03 · 11 §3 POST /me/step-up/{challengeId}/verify · OQ-72 · The browser sends the emailed
// code; the server checks it with the API as the signed-in customer and returns the step-up token.
import { z } from 'zod';
import { verifyStepUp } from '../../../../../lib/api/step-up-source';
import { problem } from '../../../../../lib/api/wire';

const bodySchema = z.object({ code: z.string().regex(/^\d{6}$/) });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!z.uuid().safeParse(id).success || !parsed.success) {
    return problem(400, 'VALIDATION_FAILED', 'The code is not valid');
  }
  return verifyStepUp(id, parsed.data.code);
}
