// story: P8-03 · screen: S10 · WCAG 2.2 AA · The queue says overdue, frozen and closed in words.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ComplianceCase } from '../../lib/api/compliance-source';
import { CaseQueue } from './case-queue';

afterEach(cleanup);

const base: ComplianceCase = {
  id: '7fc5c999-4423-4e7d-8ba2-b3f00ad218aa',
  tenantId: '8fc5c999-4423-4e7d-8ba2-b3f00ad218aa',
  transferId: '9fc5c999-4423-4e7d-8ba2-b3f00ad218aa',
  transferRef: 'NX-261221-ABC123',
  source: 'SCREENING_HIT',
  status: 'OPEN',
  level: 'MLRO',
  assignedTo: null,
  frozen: false,
  slaDueAt: '2026-12-21T10:00:00.000Z',
  slaBreached: false,
  decision: null,
  decisionRationale: null,
  decidedAt: null,
  createdAt: '2026-12-20T10:00:00.000Z',
  incomplete: false,
  actions: [],
};
const now = new Date('2026-12-21T08:00:00.000Z');

describe('CaseQueue (P8-03)', () => {
  it('names each case by its transfer, with a link that opens it', () => {
    render(<CaseQueue cases={[base]} now={now} hrefFor={(id) => `?case=${id}`} />);
    const link = screen.getByRole('link', { name: 'Open case NX-261221-ABC123' });
    expect(link.getAttribute('href')).toBe(`?case=${base.id}`);
    expect(screen.getByRole('columnheader', { name: 'Decide by' })).toBeTruthy();
    expect(screen.getByText('Nobody yet')).toBeTruthy();
  });

  it('says Overdue and Frozen in words', () => {
    render(
      <CaseQueue
        cases={[{ ...base, slaBreached: true, frozen: true, status: 'IN_REVIEW' }]}
        now={now}
        hrefFor={(id) => id}
      />,
    );
    expect(screen.getByText('Overdue')).toBeTruthy();
    expect(screen.getByText('Frozen')).toBeTruthy();
    expect(screen.getByText('In review', { exact: false })).toBeTruthy();
  });

  it('shows the outcome of a closed case instead of a deadline', () => {
    render(
      <CaseQueue
        cases={[{ ...base, status: 'CLOSED', decision: 'REJECTED' }]}
        now={now}
        hrefFor={(id) => id}
      />,
    );
    expect(screen.getByText('Rejected')).toBeTruthy();
    expect(screen.queryByText('Overdue')).toBeNull();
  });
});
