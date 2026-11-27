// story: T1-01, T1-02, T2-01, T3-01 · mock tenant API honours 11 §1, rule 11 (masking) and rule 12
import { describe, expect, it } from 'vitest';
import { C } from './fixtures';
import { createMockTenantApi, maskEmail } from './mock-tenant-api';

const NOW = new Date('2026-11-26T14:27:00Z');
const api = createMockTenantApi({ now: () => NOW });

const refs = (page: { data: { ref: string }[] }) => page.data.map((t) => t.ref.slice(-6));

describe('dashboard (T1-01)', () => {
  it('month to date: sample KPIs with exact comparisons vs the previous period', async () => {
    const d = await api.getDashboard('MONTH_TO_DATE');
    expect(d.volume).toEqual({ minor: 141_000_000n, currency: 'GBP' });
    expect(d.volumeChange).toEqual({ direction: 'up', magnitude: '11.8' });
    expect(d.transfers).toBe(4602);
    expect(d.transfersChange).toEqual({ direction: 'up', magnitude: '9.6' });
    expect(d.revenueChange).toEqual({ direction: 'up', magnitude: '12.4' });
    expect(d.successRateBps).toBe(9860);
    expect(d.successRateChange).toEqual({ direction: 'up', magnitude: '0.4' });
  });

  it('returns 30 daily volumes ending today, oldest first, all in GBP', async () => {
    const { dailyVolume } = await api.getDashboard('MONTH_TO_DATE');
    expect(dailyVolume).toHaveLength(30);
    expect(dailyVolume.at(-1)?.date).toBe('2026-11-26');
    expect(dailyVolume[0]?.date).toBe('2026-10-28');
    expect(dailyVolume.every((d) => d.volume.currency === 'GBP' && d.volume.minor > 0n)).toBe(true);
  });
});

describe('attention (T1-02)', () => {
  it('derives counts from the same data the lists show', async () => {
    const items = await api.getAttention();
    const byKind = Object.fromEntries(items.map((i) => [i.kind, i]));
    const onHold = await api.listTransfers({ filter: 'ON_HOLD' });
    expect(byKind.TRANSFERS_ON_HOLD?.count).toBe(onHold.data.length);
    const review = await api.listCustomers({ filter: 'NEEDS_REVIEW' });
    expect(byKind.KYC_TO_REVIEW?.count).toBe(review.data.length);
    expect(byKind.FAILED_PAYOUTS?.count).toBe(1);
    expect(byKind.COMPLAINTS_DUE?.businessDaysLeft).toBe(9);
  });
});

describe('transfers (T3-01)', () => {
  it('lists newest first with staff statuses only (rule 12)', async () => {
    const page = await api.listTransfers();
    expect(refs(page).slice(0, 4)).toEqual(['48213A', '48211B', '48208C', '48190D']);
    expect(page.data[2]?.staffStatus).toEqual({
      label: 'onHold',
      tone: 'warning',
      group: 'ON_HOLD',
    });
    const json = JSON.stringify(page, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
    // Staff may see the ON_HOLD *group*, but no raw 07 state may leave the server: in particular
    // nothing that tells a freeze or a compliance rejection apart (rule 12, OQ-61).
    expect(page.data.every((t) => !('status' in t))).toBe(true);
    for (const raw of ['FROZEN', 'REJECTED', 'PAYOUT_FAILED', 'SCREENING', 'AWAITING_PAYMENT']) {
      expect(json).not.toContain(raw);
    }
  });

  it('filters by staff group and searches by reference, customer, recipient or amount', async () => {
    expect(refs(await api.listTransfers({ filter: 'NEEDS_ACTION' }))).toEqual(['48190D']);
    expect(refs(await api.listTransfers({ filter: 'REFUNDED' }))).toEqual(['48097K']);
    expect(refs(await api.listTransfers({ q: 'ada okoro' }))).toEqual(['48211B', '48151H']);
    expect(refs(await api.listTransfers({ q: 'lagos' }))).toEqual(['48187E']);
    expect(refs(await api.listTransfers({ q: '18500' }))).toEqual(['48187E']);
  });

  it('pages with a cursor', async () => {
    const first = await api.listTransfers({ limit: 5 });
    const second = await api.listTransfers({ limit: 5, cursor: first.nextCursor });
    expect(new Set([...first.data, ...second.data].map((t) => t.id)).size).toBe(10);
  });
});

describe('customers (T2-01)', () => {
  it('masks emails (rule 11) and never returns the full address', async () => {
    expect(maskEmail('tunde.a@mail.co.uk')).toBe('t•••@mail.co.uk');
    const page = await api.listCustomers();
    expect(page.data.every((c) => /^.•••@/.test(c.emailMasked))).toBe(true);
    expect(JSON.stringify(page, (_, v) => (typeof v === 'bigint' ? '' : v))).not.toContain(
      'tunde.a@',
    );
  });

  it('filters by type and status group, searches by name, reference or exact email', async () => {
    expect((await api.listCustomers({ filter: 'BUSINESS' })).data.map((c) => c.ref)).toEqual([
      'BUS-00412',
    ]);
    expect((await api.listCustomers({ filter: 'RESTRICTED' })).data.map((c) => c.ref)).toEqual([
      'CUS-19620',
    ]);
    expect((await api.listCustomers({ q: 'cus-21877' })).data.map((c) => c.id)).toEqual([C.kemi]);
    expect((await api.listCustomers({ q: 'tunde.a@mail.co.uk' })).data.map((c) => c.id)).toEqual([
      C.tunde,
    ]);
    expect((await api.listCustomers({ q: 'mail.co.uk' })).data).toHaveLength(0); // no partial email search
  });
});
