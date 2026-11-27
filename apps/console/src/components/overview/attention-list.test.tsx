// story: T1-02 · screen: T01 needs attention
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AttentionList, attentionDetail, attentionTitle, formatDuration } from './attention-list';

afterEach(cleanup);

describe('attention wording', () => {
  it('reads durations naturally', () => {
    expect(formatDuration(130)).toBe('2 h 10 min');
    expect(formatDuration(38)).toBe('38 min');
    expect(formatDuration(120)).toBe('2 h');
  });

  it('uses singular and plural forms', () => {
    expect(attentionTitle({ kind: 'FAILED_PAYOUTS', count: 1 })).toBe('1 failed payout');
    expect(attentionTitle({ kind: 'TRANSFERS_ON_HOLD', count: 3, minutes: 130 })).toBe(
      '3 transfers on hold',
    );
    expect(attentionTitle({ kind: 'KYC_TO_REVIEW', count: 5 })).toBe('5 ID checks to review');
  });

  it('adds the context each kind needs', () => {
    expect(attentionDetail({ kind: 'TRANSFERS_ON_HOLD', count: 3, minutes: 130 })).toBe(
      'Oldest waiting 2 h 10 min',
    );
    expect(attentionDetail({ kind: 'TICKETS_NEAR_DEADLINE', count: 2, minutes: 38 })).toBe(
      'Next due in 38 min',
    );
    expect(attentionDetail({ kind: 'COMPLAINTS_DUE', count: 1, businessDaysLeft: 9 })).toBe(
      '9 business days left',
    );
    expect(attentionDetail({ kind: 'FAILED_PAYOUTS', count: 1 })).toBeUndefined();
  });
});

describe('AttentionList', () => {
  const items = [
    { kind: 'TRANSFERS_ON_HOLD', count: 1, minutes: 56 },
    { kind: 'FAILED_PAYOUTS', count: 1 },
  ] as const;

  it('links a row only when its queue exists', () => {
    render(
      <AttentionList
        items={items}
        hrefs={{ TRANSFERS_ON_HOLD: '/t/nexus/transactions?filter=ON_HOLD' }}
      />,
    );
    expect(screen.getByRole('link', { name: /1 transfer on hold/ }).getAttribute('href')).toBe(
      '/t/nexus/transactions?filter=ON_HOLD',
    );
    expect(screen.queryByRole('link', { name: /1 failed payout/ })).toBeNull();
    expect(screen.getByText('1 failed payout')).toBeTruthy();
  });

  it('says so when nothing needs a person', () => {
    render(<AttentionList items={[]} />);
    expect(screen.getByText('Nothing needs you right now')).toBeTruthy();
  });
});
