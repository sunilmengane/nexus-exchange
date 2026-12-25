// story: P13-02 · screen: S11 reconciliation breaks · rule 14
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { sampleBreaks, type ReconBreak } from '../../lib/api/recon-source';
import { ReconBreaksTable, breakAge } from './recon-breaks-table';

afterEach(cleanup);

const NOW = new Date('2026-12-24T09:00:00Z');
const noAction = async () => ({ error: null });

describe('ReconBreaksTable (S11)', () => {
  it('shows each break with its source, what does not match, the amount and its age', () => {
    render(<ReconBreaksTable breaks={sampleBreaks(NOW)} now={NOW} action={noAction} />);
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    const [line, ledger, balance] = rows;
    if (!line || !ledger || !balance) throw new Error('rows missing');
    expect(within(line).getByText('BRK-311')).toBeTruthy();
    expect(within(line).getByText('Money in on the statement with no ledger entry')).toBeTruthy();
    expect(within(line).getByText('Reference PAYMENT 7731')).toBeTruthy();
    expect(within(line).getByText('£302.40')).toBeTruthy();
    expect(within(line).getByText('1 day')).toBeTruthy();
    expect(
      within(ledger).getByText('In the ledger (PAYIN_SETTLED) but not on the statement'),
    ).toBeTruthy();
    expect(within(balance).getByText('-£150.00')).toBeTruthy();
    expect(within(balance).getByText('3 days')).toBeTruthy();
  });

  it('offers Post to suspense only where the API offers it (rule 14), and marks money in suspense', () => {
    const [first, second] = sampleBreaks(NOW) as [ReconBreak, ReconBreak];
    const offered: ReconBreak = { ...first, actions: ['POST_TO_SUSPENSE'] };
    const posted: ReconBreak = {
      ...first,
      id: '5a000000-0000-4000-8000-000000000399',
      ref: 'BRK-399',
      suspense: { journalId: '5a000000-0000-4000-8000-0000000003c9' },
    };
    render(<ReconBreaksTable breaks={[offered, second, posted]} now={NOW} action={noAction} />);
    const rows = screen.getAllByRole('row').slice(1);
    expect(
      within(rows[0] as HTMLElement).getByRole('button', { name: 'Post to suspense' }),
    ).toBeTruthy();
    expect(within(rows[1] as HTMLElement).queryByRole('button')).toBeNull();
    expect(within(rows[2] as HTMLElement).getByText('In suspense')).toBeTruthy();
    expect(within(rows[2] as HTMLElement).queryByRole('button')).toBeNull();
  });

  it('offers the reasoned override when an unmatched ledger entry may be the money (I-B)', () => {
    const [first] = sampleBreaks(NOW) as [ReconBreak];
    const blocked: ReconBreak = { ...first, actions: ['POST_TO_SUSPENSE_OVERRIDE'] };
    render(<ReconBreaksTable breaks={[blocked]} now={NOW} action={noAction} />);
    const row = screen.getAllByRole('row')[1] as HTMLElement;
    expect(within(row).queryByRole('button', { name: 'Post to suspense' })).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: 'Post to suspense anyway' }));
    expect(
      within(row).getByLabelText('Why this is not money the ledger already holds'),
    ).toBeTruthy();
    expect((row.querySelector('input[name="override"]') as HTMLInputElement | null)?.value).toBe(
      'true',
    );
  });

  it('I-4 says why only the override is offered for a pay-in provider line', () => {
    const [first] = sampleBreaks(NOW) as [ReconBreak];
    const blocked: ReconBreak = {
      ...first,
      actions: ['POST_TO_SUSPENSE_OVERRIDE'],
      overrideReasons: ['PAYIN_PROVIDER'],
    };
    render(<ReconBreaksTable breaks={[blocked]} now={NOW} action={noAction} />);
    const row = screen.getAllByRole('row')[1] as HTMLElement;
    expect(
      within(row).getByText(
        'From a pay-in provider: it may settle money the ledger already holds in pay-in clearing.',
      ),
    ).toBeTruthy();
    expect(within(row).queryByRole('button', { name: 'Post to suspense' })).toBeNull();
    expect(within(row).getByRole('button', { name: 'Post to suspense anyway' })).toBeTruthy();
  });

  it('says so when everything matches', () => {
    render(<ReconBreaksTable breaks={[]} now={NOW} action={noAction} />);
    expect(screen.getByText('No breaks')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('ages by whole days since the break was opened', () => {
    expect(breakAge('2026-12-24T08:00:00Z', NOW)).toBe('Today');
    expect(breakAge('2026-12-22T08:59:00Z', NOW)).toBe('2 days');
  });
});
