// story: P8-03 · screen: S10 · rules 12, 14 · The case buttons come from the API's `actions` array,
// a reason goes with each decision, and nothing is offered that the API did not offer.
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { CaseActions, type CaseFormAction } from './case-actions';

afterEach(cleanup);

const ID = '7fc5c999-4423-4e7d-8ba2-b3f00ad218aa';
const ok: CaseFormAction = async () => ({ error: null, done: 'done' });

describe('CaseActions (P8-03)', () => {
  it('draws exactly the buttons the API offers', () => {
    render(
      <CaseActions caseId={ID} actions={['RELEASE', 'REJECT', 'FREEZE', 'ASSIGN']} action={ok} />,
    );
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Release',
      'Reject and refund',
      'Freeze',
      'Assign to me',
    ]);
    expect(screen.queryByRole('button', { name: 'Unfreeze' })).toBeNull();
  });

  it('offers a re-screen instead of a release for an incomplete hold, and needs no reason for it', () => {
    render(
      <CaseActions caseId={ID} actions={['RESCREEN', 'REJECT', 'FREEZE', 'ASSIGN']} action={ok} />,
    );
    expect(screen.queryByRole('button', { name: 'Release' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Screen again' })).toBeTruthy();
  });

  it('draws nothing for a closed case', () => {
    const { container } = render(<CaseActions caseId={ID} actions={[]} action={ok} />);
    expect(container.textContent).toBe('');
  });

  it('sends the case, the chosen action and the reason; says so when done', async () => {
    const seen: Record<string, FormDataEntryValue | null>[] = [];
    const action: CaseFormAction = async (_state, form) => {
      seen.push({
        caseId: form.get('caseId'),
        action: form.get('action'),
        reason: form.get('reason'),
      });
      return { error: null, done: 'done' };
    };
    const user = userEvent.setup();
    render(<CaseActions caseId={ID} actions={['RELEASE', 'REJECT']} action={action} />);
    await user.type(screen.getByLabelText('Reason'), 'Both are different people');
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Reject and refund' }));
    });
    expect(seen).toEqual([{ caseId: ID, action: 'REJECT', reason: 'Both are different people' }]);
    expect(screen.getByRole('status').textContent).toContain('Done.');
  });

  it('shows an error without wiping the reason, and announces it politely', async () => {
    const action: CaseFormAction = async () => ({ error: 'notAvailable', done: null });
    const user = userEvent.setup();
    render(<CaseActions caseId={ID} actions={['RELEASE']} action={action} />);
    await user.type(screen.getByLabelText('Reason'), 'Both are different people');
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Release' }));
    });
    expect(screen.getByRole('status').textContent).toContain('can no longer be done');
    expect((screen.getByLabelText('Reason') as HTMLInputElement).value).toBe(
      'Both are different people',
    );
  });

  it('tells the person when a re-screen is done', async () => {
    const action: CaseFormAction = async () => ({ error: null, done: 'rescreened' });
    const user = userEvent.setup();
    render(<CaseActions caseId={ID} actions={['RESCREEN']} action={action} />);
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Screen again' }));
    });
    expect(screen.getByRole('status').textContent).toContain('Screened again');
  });
});
