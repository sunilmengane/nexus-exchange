// story: C7-01 (indicative quote) via P19-05 · 11 §3.2 POST /customer/quotes/indicative
// The browser's calculator calls this route; it calls the CustomerApi on the server, so the browser
// never touches data directly (rule 4). Body and response use the 11 §1 wire format.
import { z } from 'zod';
import { QuoteProblem, indicativeQuote } from '../../../../lib/api/quotes-source';
import { moneySchema } from '../../../../lib/api/schemas';
import { problem, quoteToWire } from '../../../../lib/api/wire';

// `live`: priced by the API (Home calculator, P5-02); Send money stays on the mock until transfers
// come from the API too.
const requestSchema = z.object({
  send: moneySchema,
  to: z.literal('NGN'),
  live: z.boolean().optional(),
});

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return problem(400, 'INVALID_JSON', 'Request body is not JSON');
  }
  const parsed = requestSchema.safeParse(body);
  if (!parsed.success || parsed.data.send.minor <= 0n) {
    return problem(422, 'INVALID_AMOUNT', 'Send amount must be a positive GBP amount');
  }
  try {
    const quote = await indicativeQuote(
      parsed.data.send,
      parsed.data.to,
      parsed.data.live ?? false,
    );
    return Response.json(quoteToWire(quote), { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    if (error instanceof QuoteProblem) return problem(error.status, error.code, 'Quote refused');
    throw error;
  }
}
