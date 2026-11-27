// story: C11-06 · GET /api/transfers/export returns a complete CSV download
import { describe, expect, it } from 'vitest';
import { createMockCustomerApi } from '../../../../lib/api/mock/mock-customer-api';
import { GET } from './route';

describe('GET /api/transfers/export', () => {
  it('downloads every matching transfer as CSV', async () => {
    const res = await GET(new Request('http://test/api/transfers/export'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toMatch(
      /^attachment; filename="nexus-activity-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    const body = await res.text();
    expect(body.trimEnd().split('\r\n').length).toBeGreaterThanOrEqual(9); // header + 8 sample transfers
  });

  it('honours the filter and search of the current view', async () => {
    const done = await (
      await GET(new Request('http://test/api/transfers/export?filter=DONE'))
    ).text();
    expect(done).toContain('"Delivered"');
    expect(done).not.toContain('"Sending to bank"');
    const search = await (
      await GET(new Request('http://test/api/transfers/export?q=kunle'))
    ).text();
    expect(search.trimEnd().split('\r\n')).toHaveLength(2);
  });
});

describe('listTransfers search and date window (C11-01, 11 §1)', () => {
  const api = createMockCustomerApi({ now: () => new Date('2026-11-26T14:27:00Z') });

  it('searches by name, reference or amount', async () => {
    const refs = async (q: string) =>
      (await api.listTransfers({ q })).data.map((t) => t.ref.slice(-6));
    expect(await refs('chinedu')).toEqual(['48190B', '46510G']);
    expect(await refs('47551')).toEqual(['47551D']);
    expect(await refs('300')).toEqual(['48213A']);
    expect(await refs('£500')).toEqual(['47902C']);
    expect(await refs('nobody')).toEqual([]);
  });

  it('keeps only transfers created from a given instant', async () => {
    const recent = await api.listTransfers({ createdFrom: new Date('2026-11-23T00:00:00Z') });
    expect(recent.data.map((t) => t.ref.slice(-6))).toEqual([
      '46981F',
      '48213A',
      '48190B',
      '47902C',
      '47551D',
    ]);
  });
});
