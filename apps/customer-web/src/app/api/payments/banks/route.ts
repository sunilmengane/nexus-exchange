// story: C7-08, C8-01 · The banks for the W02 bank picker (11 §3.2, through the API).
import { TransferProblem, listPayByBankBanks } from '../../../../lib/api/transfers-source';
import { problem } from '../../../../lib/api/wire';

export async function GET(request: Request) {
  const country = new URL(request.url).searchParams.get('country') ?? 'GB';
  if (!/^[A-Z]{2}$/.test(country)) return problem(400, 'VALIDATION_FAILED', 'Invalid country');
  try {
    return Response.json(
      { banks: await listPayByBankBanks(country) },
      { headers: { 'cache-control': 'no-store' } },
    );
  } catch (error) {
    if (error instanceof TransferProblem) return problem(error.status, error.code, error.message);
    throw error;
  }
}
