// story: C3-01 · screens M05–M07 · PUT /v1/customer/kyc/steps/{step}: one wizard step saved, so it
// resumes on any device (C3-01 AC1). The API checks every field.
import { problem } from '../../../../../lib/api/wire';
import { forward } from '../../forward';

const STEPS = new Set(['personal', 'address', 'purpose']);

export async function PUT(request: Request, { params }: { params: Promise<{ step: string }> }) {
  const { step } = await params;
  if (!STEPS.has(step)) return problem(404, 'NOT_FOUND', 'No such step');
  const body: unknown = await request.json().catch(() => null);
  if (body === null || typeof body !== 'object') {
    return problem(400, 'VALIDATION_FAILED', 'The details are not valid');
  }
  return forward(`/v1/customer/kyc/steps/${step}`, 'PUT', body);
}
