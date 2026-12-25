// story: P8-03 · screen: T02 drawer · EC-CO-06 · The Escalate form: rendered from `actions`, a
// reason is sent with a key made once, and the done text afterwards.
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { EscalateHold, type EscalateAction } from './escalate-hold';
import { TransferDetail } from './transfer-detail';
import { createMockTenantApi } from '../../lib/api/mock/mock-tenant-api';
import { transfers } from '../../lib/api/mock/fixtures';

afterEach(cleanup);

const ID = '7fc5c999-4423-4e7d-8ba2-b3f00ad218aa';
const NOW = new Date('2026-11-26T14:27:00Z');
const api = createMockTenantApi({ now: () => NOW });

describe('EscalateHold (P8-03)', () => {
  it('sends the reason and the key, then says it was handed on', async () => {
    const seen: FormData[] = [];
    const action: EscalateAction = async (_state, form) => {
      seen.push(form);
      return { error: null, escalated: true };
    };
    const user = userEvent.setup();
    render(<EscalateHold transferId={ID} action={action} />);
    await user.type(screen.getByLabelText('Reason for handing on'), 'Possible sanctions match');
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Hand on for review' }));
    });
    expect(seen[0]?.get('transferId')).toBe(ID);
    expect(seen[0]?.get('reason')).toBe('Possible sanctions match');
    expect(String(seen[0]?.get('idempotencyKey'))).toMatch(/^console-escalate-/);
    expect(screen.getByRole('status').textContent).toMatch(/handed on/i);
  });

  it('shows what went wrong', async () => {
    const action: EscalateAction = async () => ({ error: 'notAvailable' });
    const user = userEvent.setup();
    render(<EscalateHold transferId={ID} action={action} />);
    await user.type(screen.getByLabelText('Reason for handing on'), 'Possible sanctions match');
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Hand on for review' }));
    });
    expect(screen.getByText(/can no longer be handed on/i)).toBeTruthy();
  });

  it('the transfer panel shows it only when the API offers ESCALATE', async () => {
    const f = transfers.find((t) => t.refSuffix === '48208C');
    const base = f ? await api.getTransfer(f.id) : null;
    if (!base) throw new Error('fixture');
    const escalate: EscalateAction = async () => ({ error: null });
    const { unmount } = render(
      <TransferDetail detail={{ ...base, actions: [] }} escalate={escalate} now={NOW} />,
    );
    expect(screen.queryByRole('button', { name: 'Hand on for review' })).toBeNull();
    unmount();
    render(
      <TransferDetail detail={{ ...base, actions: ['ESCALATE'] }} escalate={escalate} now={NOW} />,
    );
    expect(screen.getByRole('button', { name: 'Hand on for review' })).toBeTruthy();
  });
});
