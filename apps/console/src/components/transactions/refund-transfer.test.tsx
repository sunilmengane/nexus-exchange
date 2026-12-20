// story: T3-05 · screen: T02 drawer · The Refund form: a new Idempotency-Key after a failed
// attempt, the emailed code step (OQ-80) and the success text after a refund.
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { StepUpResult } from '@nexus/web-auth/step-up';
import { RefundTransfer, type RefundAction } from './refund-transfer';

afterEach(cleanup);

const ID = '7fc5c999-4423-4e7d-8ba2-b3f00ad218aa';
const keyOf = (container: HTMLElement) =>
  container.querySelector<HTMLInputElement>('input[name=idempotencyKey]')?.value;

async function submit(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Reason for the refund'), 'Customer asked to cancel');
  await act(async () => {
    await user.click(screen.getByRole('button', { name: 'Refund transfer' }));
  });
}

describe('RefundTransfer (T3-05)', () => {
  it('uses a new Idempotency-Key after a failed attempt', async () => {
    const seen: string[] = [];
    const action: RefundAction = async (_state, form) => {
      seen.push(String(form.get('idempotencyKey')));
      return { error: 'generic' };
    };
    const user = userEvent.setup();
    const { container } = render(<RefundTransfer transferId={ID} action={action} />);
    const first = keyOf(container);
    await submit(user);
    expect(screen.getByText(/could not refund/i)).toBeTruthy();
    expect(keyOf(container)).not.toBe(first);
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Refund transfer' }));
    });
    expect(seen).toHaveLength(2);
    expect(seen[1]).not.toBe(seen[0]);
  });

  it('shows the success text after a refund', async () => {
    const action: RefundAction = async () => ({ error: null, refunded: true });
    const user = userEvent.setup();
    render(<RefundTransfer transferId={ID} action={action} />);
    await submit(user);
    expect(
      screen.getByText('Refund started. The customer is paid back the way they paid.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Refund transfer' })).toBeNull();
  });

  it('OQ-80: asks for the emailed code, then refunds once more with the token', async () => {
    const calls: Array<Record<string, FormDataEntryValue | null>> = [];
    const action: RefundAction = async (_state, form) => {
      calls.push({
        reason: form.get('reason'),
        stepUpToken: form.get('stepUpToken'),
        key: form.get('idempotencyKey'),
      });
      return form.get('stepUpToken')
        ? { error: null, refunded: true }
        : { error: 'stepUp', challengeId: 'c-5' };
    };
    const verified: Array<[string, string]> = [];
    const verifyCode = async (challengeId: string, code: string): Promise<StepUpResult> => {
      verified.push([challengeId, code]);
      return code === '123456'
        ? { kind: 'ok', token: 'step-token-5' }
        : { kind: 'wrong', remaining: 4 };
    };
    const user = userEvent.setup();
    render(<RefundTransfer transferId={ID} action={action} verifyCode={verifyCode} />);
    await submit(user);
    // The refund is held back: the code step shows, the reason is not lost.
    expect(await screen.findByRole('heading', { name: 'Confirm it is you' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Refund transfer' })).toBeNull();
    await act(async () => {
      await user.type(screen.getByLabelText('6-digit code'), '000000');
      await user.click(screen.getByRole('button', { name: 'Confirm' }));
    });
    expect((await screen.findByRole('alert')).textContent).toContain('4 tries left');
    await act(async () => {
      await user.type(screen.getByLabelText('6-digit code'), '123456');
      await user.click(screen.getByRole('button', { name: 'Confirm' }));
    });
    expect(
      await screen.findByText('Refund started. The customer is paid back the way they paid.'),
    ).toBeTruthy();
    expect(verified).toEqual([
      ['c-5', '000000'],
      ['c-5', '123456'],
    ]);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.stepUpToken).toBeNull();
    expect(calls[1]).toMatchObject({
      stepUpToken: 'step-token-5',
      reason: 'Customer asked to cancel',
    });
  });

  it('OQ-80: backing out of the code step returns to the reason form, nothing refundd', async () => {
    const action: RefundAction = async () => ({ error: 'stepUp', challengeId: 'c-6' });
    const user = userEvent.setup();
    render(
      <RefundTransfer
        transferId={ID}
        action={action}
        verifyCode={async () => ({ kind: 'error' })}
      />,
    );
    await submit(user);
    await screen.findByRole('heading', { name: 'Confirm it is you' });
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Refund transfer' })).toBeTruthy();
    expect(screen.queryByText(/Refund started/)).toBeNull();
  });
});
