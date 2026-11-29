// story: T1-01, T1-02, T2-01, T3-01, T3-02 · mock tenant API honours 11 §1, rule 11 (masking) and rule 12
import { describe, expect, it } from 'vitest';
import { C, transfers } from './fixtures';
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
    expect(page.data.every((c) => c.emailMasked !== null && /^.•••@/.test(c.emailMasked))).toBe(
      true,
    );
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

describe('transfer detail (T3-02)', () => {
  const idOf = (suffix: string) => {
    const f = transfers.find((t) => t.refSuffix === suffix);
    if (!f) throw new Error(suffix);
    return f.id;
  };

  it('returns null for an unknown id, as for another tenant (404, no existence leak)', async () => {
    expect(await api.getTransfer('d1000000-0000-4000-8000-999999999999')).toBeNull();
  });

  it('carries the quote snapshot: fee, total, rate and the tenant margin, not the Client margin', async () => {
    const d = await api.getTransfer(idOf('48213A'));
    expect(d?.quote).toEqual({
      fee: { minor: 240n, currency: 'GBP' },
      total: { minor: 30_240n, currency: 'GBP' },
      customerRate: '1937.12',
      tenantMarginBps: 40,
      tenantRevenue: { minor: 120n, currency: 'GBP' },
    });
    expect(d?.quote).not.toHaveProperty('clientRevenue'); // tenant.showClientMargin off (14 §)
    expect(d?.recipient.accountMasked).toBe('••••3456');
  });

  it('shows a delivered transfer as a finished timeline with an accepted payout', async () => {
    const d = await api.getTransfer(idOf('48211B'));
    expect(d?.timeline.map((s) => s.event)).toEqual([
      'created',
      'paymentReceived',
      'checksStarted',
      'checksPassed',
      'converted',
      'sentToBank',
      'delivered',
    ]);
    expect(d?.timeline.every((s) => s.state === 'DONE')).toBe(true);
    expect(d?.timeline[0]?.actor).toEqual({ type: 'CUSTOMER', name: 'Ada Okoro' });
    expect(d?.payoutAttempts).toEqual([
      expect.objectContaining({ attempt: 1, partner: 'Paystack', result: 'ACCEPTED' }),
    ]);
    expect(d?.compliance).toEqual({ status: 'CLEARED', caseRef: null });
  });

  it("a failed payout carries the partner's message and a failed step", async () => {
    const d = await api.getTransfer(idOf('48190D'));
    expect(d?.timeline.at(-1)).toMatchObject({ event: 'payoutFailed', state: 'FAILED' });
    expect(d?.payoutAttempts[0]).toMatchObject({
      result: 'REJECTED',
      partnerMessage: 'Account closed (code 04)',
      partnerRef: 'PSK-48190D',
    });
  });

  it('rule 12: a held transfer shows "under review" and the case ref (ADMIN reads compliance), never a reason', async () => {
    const d = await api.getTransfer(idOf('48208C'));
    expect(d?.timeline.at(-1)).toMatchObject({ event: 'onHold', state: 'CURRENT' });
    expect(d?.compliance).toEqual({ status: 'IN_REVIEW', caseRef: 'CASE-7781' });
    expect(Object.keys(d?.compliance ?? {})).toEqual(['status', 'caseRef']);
    expect(d?.payoutAttempts).toEqual([]);
  });

  it('timeline steps are in order and never in the future', async () => {
    for (const f of transfers) {
      const d = await api.getTransfer(f.id);
      const times = d?.timeline.map((s) => Date.parse(s.at)) ?? [];
      expect(times).toEqual([...times].sort((a, b) => a - b));
      expect(Math.max(...times)).toBeLessThanOrEqual(NOW.getTime());
    }
  });
});

describe('customer 360 (T2-02)', () => {
  it('returns null for an unknown id, as for another tenant (404)', async () => {
    expect(await api.getCustomer('c1000000-0000-4000-8000-999999999999')).toBeNull();
  });

  it('rule 11: personal details arrive masked, never in full', async () => {
    const d = await api.getCustomer(C.tunde);
    expect(d?.personal).toEqual({
      phoneMasked: '+44 •••• ••4471',
      dateOfBirthMasked: '••/••/1991',
      addressMasked: '•• Kings Road, London',
      nationalities: ['GB', 'NG'],
      occupation: 'Civil engineer',
    });
    const wire = JSON.stringify(d, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
    expect(wire).not.toContain('tunde.a@');
    expect(wire).not.toContain('7700'); // no unmasked phone digits
    expect(d?.emailMasked).toBe('t•••@mail.co.uk');
  });

  it('stats: delivered count, half-even average, last active and open tickets', async () => {
    const d = await api.getCustomer(C.tunde);
    expect(d?.stats).toEqual({
      transferCount: 52,
      averageTransfer: { minor: 27_462n, currency: 'GBP' }, // £14,280 / 52 = £274.615…
      lastActiveAt: '2026-11-26T14:02:00.000Z',
      openTickets: 1,
    });
  });

  it('limits: rolling windows against the tier limits from 06 §6.1, counting transfers in flight', async () => {
    const d = await api.getCustomer(C.tunde);
    expect(d?.limits.windows).toEqual([
      {
        window: 'ROLLING_30_DAYS',
        used: { minor: 45_000n, currency: 'GBP' }, // £300 + £150, both still in flight
        limit: { minor: 1_500_000n, currency: 'GBP' },
      },
      {
        window: 'ROLLING_365_DAYS',
        used: { minor: 1_473_000n, currency: 'GBP' },
        limit: { minor: 10_000_000n, currency: 'GBP' },
      },
    ]);
  });

  it('every customer stays inside their tier limits (the sample data is possible)', async () => {
    for (const id of Object.values(C)) {
      const d = await api.getCustomer(id);
      for (const w of d?.limits.windows ?? []) {
        if (w.limit) expect(w.used.minor).toBeLessThanOrEqual(w.limit.minor);
      }
    }
  });

  it('recipients come from the same transfers the lists show, with a failed payout flagged', async () => {
    const d = await api.getCustomer(C.tunde);
    expect(d?.recipients).toEqual([
      expect.objectContaining({
        name: 'Ngozi Adeyemi',
        accountMasked: '••3456',
        transferCount: 1,
        lastPayoutFailedAt: null,
      }),
      expect.objectContaining({
        name: 'Chinedu Okafor',
        accountMasked: '••7781',
        transferCount: 1,
        lastPayoutFailedAt: '2026-11-26T09:15:00.000Z',
      }),
    ]);
    const tx = await api.listTransfers({ customerId: C.tunde });
    expect(tx.data.map((t) => t.recipient.name).sort()).toEqual([
      'Chinedu Okafor',
      'Ngozi Adeyemi',
    ]);
  });

  it('a business has no personal block (T2-06) and a business limit with no 365-day cap', async () => {
    const d = await api.getCustomer(C.okon);
    expect(d?.personal).toBeNull();
    expect(d?.limits.windows[1]?.limit).toBeNull();
  });

  it('a customer still in KYC has no tier, so no limits yet', async () => {
    const d = await api.getCustomer(C.daniel);
    expect(d?.limits.windows).toEqual([]);
    expect(d?.stats.averageTransfer).toBeNull();
    expect(d?.personal?.dateOfBirthMasked).toBeNull();
  });
});
