// story: C11-02, C11-04 · screens M15, M19, M20 · rule 14 · The buttons under the tracking timeline
// come from the API's actions: a failed payout's REFUND belongs to M20, never to the requote screen.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TransferDetail } from '../../lib/api/schemas';
import { a11yProblems } from '../../lib/test/a11y';
import { TransferActions } from './transfer-actions';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
afterEach(cleanup);

const transfer = (actions: TransferDetail['actions']) => ({
  id: '6b1f6f2e-1c1d-4c55-9a43-0f6a2b1f1c01',
  total: { minor: 15_240n, currency: 'GBP' as const },
  recipient: {
    name: 'Chinedu Okafor',
    bankName: 'GTBank',
    accountLast4: '7781',
  } as TransferDetail['recipient'],
  actions,
});

describe('TransferActions', () => {
  it('C11-04 a requote (ACCEPT_REQUOTE, REFUND) links to the new-rate screen', () => {
    render(<TransferActions transfer={transfer(['ACCEPT_REQUOTE', 'REFUND'])} />);
    expect(screen.getByRole('link', { name: 'Review the new rate' })).toBeTruthy();
  });

  it('C11-04 a short payment (REFUND only) offers the refund here, not the new-rate screen', () => {
    const { container } = render(<TransferActions transfer={transfer(['REFUND'])} />);
    expect(a11yProblems(container)).toEqual([]);
    expect(screen.queryByRole('link', { name: 'Review the new rate' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Refund me' })).toBeTruthy();
    expect(screen.getByText(/less than the total/)).toBeTruthy();
  });

  it('C11-04 a failed payout (CORRECT_RECIPIENT, REFUND) does not offer the new-rate screen: M20 answers it', () => {
    const { container } = render(
      <TransferActions transfer={transfer(['CORRECT_RECIPIENT', 'REFUND'])} />,
    );
    expect(screen.queryByRole('link', { name: 'Review the new rate' })).toBeNull();
    expect(container.textContent).toBe('');
  });
});
