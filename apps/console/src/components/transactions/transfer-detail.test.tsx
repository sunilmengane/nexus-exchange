// story: T3-02 · screen: T02 drawer · rules 11, 12 · tenant.showClientMargin (14 §)
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { TenantTransferDetail } from '../../lib/api/schemas';
import { createMockTenantApi } from '../../lib/api/mock/mock-tenant-api';
import { transfers } from '../../lib/api/mock/fixtures';
import { TransferDetail, eventText } from './transfer-detail';

afterEach(cleanup);

const NOW = new Date('2026-11-26T14:27:00Z');
const api = createMockTenantApi({ now: () => NOW });

async function detailOf(suffix: string): Promise<TenantTransferDetail> {
  const f = transfers.find((t) => t.refSuffix === suffix);
  const d = f ? await api.getTransfer(f.id) : null;
  if (!d) throw new Error(suffix);
  return d;
}

describe('TransferDetail (T3-02)', () => {
  it('a failed payout leads with what the bank said, and the attempt shows the partner ref', async () => {
    render(<TransferDetail detail={await detailOf('48190D')} now={NOW} />);
    expect(screen.getByText('GTBank rejected the payout.')).toBeTruthy();
    const attempts = screen.getByRole('heading', { name: 'Payout attempts' }).parentElement;
    if (!attempts) throw new Error('no payout section');
    expect(within(attempts).getByText('Rejected')).toBeTruthy();
    expect(within(attempts).getByText(/Partner ref PSK-48190D/)).toBeTruthy();
  });

  it('shows the quote snapshot with exact amounts and the tenant margin only', async () => {
    render(<TransferDetail detail={await detailOf('48213A')} now={NOW} />);
    expect(screen.getByText('£300.00')).toBeTruthy();
    expect(screen.getByText('£2.40')).toBeTruthy();
    expect(screen.getByText('£302.40')).toBeTruthy();
    expect(screen.getByText('1 GBP = 1,937.12 NGN')).toBeTruthy();
    expect(screen.getByText('Your revenue')).toBeTruthy();
    expect(screen.getByText('£1.20')).toBeTruthy();
    expect(screen.queryByText('Platform margin')).toBeNull(); // showClientMargin off
    expect(screen.getByText(/Access Bank · ••••3456 · name checked/)).toBeTruthy();
  });

  it('shows the Platform margin only when the API sends it', async () => {
    const d = await detailOf('48213A');
    const withClient = {
      ...d,
      quote: { ...d.quote, clientRevenue: { minor: 90n, currency: 'GBP' as const } },
    };
    render(<TransferDetail detail={withClient} now={NOW} />);
    expect(screen.getByText('Platform margin')).toBeTruthy();
    expect(screen.getByText('£0.90')).toBeTruthy();
  });

  it('rule 12: a held transfer shows "Under review" and the case ref, with a current step read aloud', async () => {
    const { container } = render(<TransferDetail detail={await detailOf('48208C')} now={NOW} />);
    expect(screen.getByText('Under review')).toBeTruthy();
    expect(screen.getByText('Case CASE-7781')).toBeTruthy();
    expect(screen.getByText('Current step')).toBeTruthy();
    expect(screen.getByText('Not sent to a payout partner yet.')).toBeTruthy();
    expect(container.textContent).not.toMatch(/ON_HOLD|FROZEN|sanction|SAR/i);
  });

  it('names who did each step', async () => {
    render(<TransferDetail detail={await detailOf('48211B')} now={NOW} />);
    const timeline = screen.getByRole('heading', { name: 'Timeline' }).parentElement;
    if (!timeline) throw new Error('no timeline');
    const steps = within(timeline).getAllByRole('listitem');
    expect(steps).toHaveLength(7);
    expect(steps[0]?.textContent).toMatch(/Transfer created.*by Ada Okoro$/);
    expect(steps[1]?.textContent).toMatch(/Payment received.*automatic$/);
    expect(steps[6]?.textContent).toMatch(/Delivered.*Paystack$/);
  });

  it('reads an unknown event from a newer API as a neutral step', () => {
    expect(eventText('payoutUnconfirmed')).toBe('Payout not confirmed');
    expect(eventText('somethingNew')).toBe('Processing');
  });
});

describe('TransferDetail: release and degraded data (T3-03)', () => {
  const release = async () => ({ error: null });

  it('renders the Release form only when the API offers RELEASE and a handler is given', async () => {
    const held = { ...(await detailOf('48208C')), actions: ['RELEASE' as const] };
    const { rerender } = render(<TransferDetail detail={held} now={NOW} release={release} />);
    expect(screen.getByRole('button', { name: 'Release transfer' })).toBeTruthy();
    expect(screen.getByLabelText('Reason for releasing')).toBeTruthy();
    rerender(<TransferDetail detail={{ ...held, actions: [] }} now={NOW} release={release} />);
    expect(screen.queryByRole('button', { name: 'Release transfer' })).toBeNull();
    rerender(<TransferDetail detail={held} now={NOW} />);
    expect(screen.queryByRole('button', { name: 'Release transfer' })).toBeNull();
  });

  it('T3-05 renders the Refund form only when the API offers REFUND, and shows the refund status', async () => {
    const d = { ...(await detailOf('48208C')), actions: ['REFUND' as const] };
    const refund = async () => ({ error: null });
    const { rerender } = render(<TransferDetail detail={d} now={NOW} refund={refund} />);
    expect(screen.getByRole('button', { name: 'Refund transfer' })).toBeTruthy();
    rerender(<TransferDetail detail={{ ...d, actions: [] }} now={NOW} refund={refund} />);
    expect(screen.queryByRole('button', { name: 'Refund transfer' })).toBeNull();
    rerender(<TransferDetail detail={d} now={NOW} />);
    expect(screen.queryByRole('button', { name: 'Refund transfer' })).toBeNull();
    rerender(
      <TransferDetail
        detail={{ ...d, actions: [], refund: { status: 'PENDING_APPROVAL', attempt: 1 } }}
        now={NOW}
      />,
    );
    expect(screen.getByText('Refund: PENDING_APPROVAL')).toBeTruthy();
  });

  it('hides an unknown (ZZ) country and names an unnamed staff actor', async () => {
    const d = await detailOf('48211B');
    const degraded = {
      ...d,
      customer: { ...d.customer, country: 'ZZ' },
      timeline: d.timeline.map((s) => ({ ...s, actor: { type: 'STAFF' as const, name: null } })),
    };
    const { container } = render(<TransferDetail detail={degraded} now={NOW} />);
    expect(container.textContent).not.toContain('(ZZ)');
    expect(container.textContent).toContain('by staff');
    expect(container.textContent).not.toMatch(/by\s*$/m);
  });

  it('accepts a degraded account mask from the API', async () => {
    const { tenantTransferDetailSchema } = await import('../../lib/api/schemas');
    expect(
      tenantTransferDetailSchema.shape.recipient.shape.accountMasked.safeParse('••••').success,
    ).toBe(true);
    expect(
      tenantTransferDetailSchema.shape.recipient.shape.accountMasked.safeParse('0123456785')
        .success,
    ).toBe(false);
  });
});
