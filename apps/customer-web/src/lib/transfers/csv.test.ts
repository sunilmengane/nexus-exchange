// story: C11-06 · W04 export: exact amounts, customer labels only (rule 12), CSV injection guard
import { describe, expect, it } from 'vitest';
import { createMockCustomerApi } from '../api/mock/mock-customer-api';
import { csvCell, exportFileName, exportWindowStart, transfersToCsv } from './csv';

const NOW = new Date('2026-11-26T14:27:00Z');

describe('csvCell', () => {
  it('quotes every cell and doubles quotes (RFC 4180)', () => {
    expect(csvCell('Ngozi')).toBe('"Ngozi"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('a,b')).toBe('"a,b"');
  });

  it('neutralises cells a spreadsheet would run as a formula', () => {
    for (const payload of ['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\tx', '\rx']) {
      expect(csvCell(payload).startsWith(`"'`), payload).toBe(true);
    }
    expect(csvCell('300.00')).toBe('"300.00"');
  });
});

describe('transfersToCsv', () => {
  it('writes exact decimals, customer status labels and no raw states', async () => {
    const { data } = await createMockCustomerApi({ now: () => NOW }).listTransfers();
    const csv = transfersToCsv(data);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.slice(1).trimEnd().split('\r\n');
    expect(lines[0]).toBe(
      '"Reference","Created (UTC)","Recipient","Bank","You sent","Sent currency","They got","Received currency","Status"',
    );
    expect(lines).toHaveLength(data.length + 1);
    const ngozi = lines.find((l) => l.includes('48213A'));
    expect(ngozi).toBe(
      '"NX-261126-48213A","2026-11-26T14:02:00.000Z","Ngozi Adeyemi","Access Bank","300.00","GBP","581136.00","NGN","Sending to bank"',
    );
    expect(csv).toContain('"Under review"');
    for (const raw of ['ON_HOLD', 'PAYOUT_FAILED', 'PAYOUT_SUBMITTED'])
      expect(csv).not.toContain(raw);
  });
});

describe('export window and file name', () => {
  it('covers at most the last 12 months (C11-06)', () => {
    expect(exportWindowStart(NOW).toISOString()).toBe('2025-11-26T14:27:00.000Z');
  });

  it('names the file by date', () => {
    expect(exportFileName(NOW)).toBe('nexus-activity-2026-11-26.csv');
  });
});
