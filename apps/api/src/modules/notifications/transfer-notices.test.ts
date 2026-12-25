// story: P12-01 · 17 §2 · rule 12 · The copy of every transfer notice, on every channel it uses.
import { NOTICE_CHANNELS, type TransferNoticeKind } from '@nexus/core';
import { describe, expect, it } from 'vitest';
import { renderTransferNotice } from './transfer-notices';

const values = {
  brand: 'Nexus',
  ref: 'NX-261222-AB12CD',
  total: { minor: 50300n, currency: 'GBP' as const },
  receive: { minor: 98800000n, currency: 'NGN' as const },
};
const all = Object.entries(NOTICE_CHANNELS).flatMap(([kind, channels]) =>
  channels.map((channel) => ({
    kind: kind as TransferNoticeKind,
    channel,
    ...renderTransferNotice(kind as TransferNoticeKind, channel, values),
  })),
);

describe('transfer notice copy (P12-01)', () => {
  it('Review-5 no notification mentions compliance (Under review only)', () => {
    for (const n of all) {
      expect(`${n.subject} ${n.text}`).not.toMatch(
        /review|complian|sanction|screen|aml|fraud|suspicio|investigat|hold|frozen|freez|reject|sar\b|mlro|police|report/i,
      );
    }
  });

  it('every notice names the transfer and the brand, and fills every variable', () => {
    for (const n of all) {
      expect(n.text).toContain(values.ref);
      expect(n.text).toContain(values.brand);
      expect(`${n.subject} ${n.text}`).not.toMatch(/[{}]|\[PLACEHOLDER/);
    }
  });

  it('17 §2 SMS carries no account number and fits two messages', () => {
    for (const n of all.filter((x) => x.channel === 'SMS')) {
      expect(n.text).not.toMatch(/\d{8,}/);
      expect(n.text.length).toBeLessThanOrEqual(306);
    }
  });
});
