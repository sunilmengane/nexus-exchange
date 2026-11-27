// story: C11-06 · GET /api/transfers/export?filter=&q= → CSV of up to 12 months of activity (W04).
import { getCustomerApi } from '../../../../lib/api/customer-api';
import type { CustomerTransfer } from '../../../../lib/api/schemas';
import { exportFileName, exportWindowStart, transfersToCsv } from '../../../../lib/transfers/csv';
import { parseActivityParams } from '../../../../lib/transfers/params';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const { filter, q } = parseActivityParams(Object.fromEntries(url.searchParams));
  const now = new Date();
  const createdFrom = exportWindowStart(now);
  const api = getCustomerApi();

  // Walk every page (max page size, 11 §1) so the export is complete, not just the first page.
  const all: CustomerTransfer[] = [];
  let cursor: string | null = null;
  do {
    const page = await api.listTransfers({ limit: 200, cursor, filter, q, createdFrom });
    all.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor);

  return new Response(transfersToCsv(all), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${exportFileName(now)}"`,
      'cache-control': 'no-store',
    },
  });
}
