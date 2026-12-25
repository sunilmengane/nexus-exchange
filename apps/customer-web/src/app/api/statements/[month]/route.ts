// story: C9-05, C12-01 · GET /api/statements/{month} → the month's CSV, built by the API from the
// ledger (BR-MN-04 amounts). The browser never holds the access token: the server calls the API.
import { parseStatementMonth } from '@nexus/core';
import { statementCsv } from '../../../../lib/api/wallet-source';

export async function GET(_request: Request, { params }: { params: Promise<{ month: string }> }) {
  const month = parseStatementMonth((await params).month);
  if (!month) return new Response(null, { status: 404 });
  const res = await statementCsv(month);
  if (!res.ok) return new Response(null, { status: res.status === 400 ? 404 : res.status });
  return new Response(res.body, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="statement-${month}.csv"`,
      'cache-control': 'no-store',
    },
  });
}
