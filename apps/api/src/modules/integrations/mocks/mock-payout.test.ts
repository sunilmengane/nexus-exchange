// story: P4-01 · 12 §6 (payout magic amounts) · rule 9
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { payoutPort } from '../payout';
import { mockPayout } from './mock-payout';

const request = (payoutRef: string, minor: bigint) => ({
  payoutRef,
  amount: { minor, currency: 'NGN' as const },
  recipient: { bankCode: '058', accountNumber: '0123456785', name: 'Test Okafor' },
  narration: 'NX-TEST',
});

describe('mock payout partner', () => {
  it('accepts and succeeds after the delay', async () => {
    let now = 0;
    const port = mockPayout({ delaySeconds: 10, now: () => now });
    expect((await port.submit(request('PO-a-1', 1000n))).status).toBe('ACCEPTED');
    now = 9_999;
    expect(await port.getStatus('PO-a-1')).toBe('PENDING');
    now = 10_000;
    expect(await port.getStatus('PO-a-1')).toBe('SUCCEEDED');
    expect(await port.getStatus('PO-none-1')).toBe('NOT_FOUND');
  });

  it('12 §6: ending 13 kobo is refused, ending 99 is unknown then succeeds after 2 polls', async () => {
    const port = mockPayout({ delaySeconds: 10 });
    expect((await port.submit(request('PO-b-1', 1013n))).status).toBe('REJECTED');
    expect(await port.getStatus('PO-b-1')).toBe('FAILED');
    expect((await port.submit(request('PO-c-1', 1099n))).status).toBe('UNKNOWN');
    expect(await port.getStatus('PO-c-1')).toBe('PENDING');
    expect(await port.getStatus('PO-c-1')).toBe('SUCCEEDED');
  });

  it('12 §6: ending 77 is paid, then RETURNED a minute after the payment', async () => {
    let now = 0;
    const port = mockPayout({ delaySeconds: 10, now: () => now });
    expect((await port.submit(request('PO-e-1', 1077n))).status).toBe('ACCEPTED');
    now = 10_000;
    expect(await port.getStatus('PO-e-1')).toBe('SUCCEEDED');
    now = 69_999;
    expect(await port.getStatus('PO-e-1')).toBe('SUCCEEDED');
    now = 70_000;
    expect(await port.getStatus('PO-e-1')).toBe('RETURNED');
    // The port says when to look again, because this partner has no webhook.
    expect(port.returnWatchSeconds).toBe(71);
  });

  it('with a directory, a payout survives a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mock-payout-'));
    try {
      await mockPayout({ delaySeconds: 0, dir }).submit(request('PO-d-1', 1000n));
      expect(await mockPayout({ delaySeconds: 0, dir }).getStatus('PO-d-1')).toBe('SUCCEEDED');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('EC-ST-14: refused in production, and only mock mode selects it', () => {
    expect(() => payoutPort('mock', 'production')).toThrow(/refused/);
    expect(() => payoutPort('live', undefined)).toThrow(/no live payout adapter/);
  });
});
