// story: T3-03 · screen: T02 drawer · The Release form: a new Idempotency-Key after a failed
// attempt, and the success text after a release.
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { ReleaseHold, type ReleaseAction } from './release-hold';

afterEach(cleanup);

const ID = '7fc5c999-4423-4e7d-8ba2-b3f00ad218aa';
const keyOf = (container: HTMLElement) =>
  container.querySelector<HTMLInputElement>('input[name=idempotencyKey]')?.value;

async function submit(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Reason for releasing'), 'Checked: a different person');
  await act(async () => {
    await user.click(screen.getByRole('button', { name: 'Release transfer' }));
  });
}

describe('ReleaseHold (T3-03)', () => {
  it('uses a new Idempotency-Key after a failed attempt', async () => {
    const seen: string[] = [];
    const action: ReleaseAction = async (_state, form) => {
      seen.push(String(form.get('idempotencyKey')));
      return { error: 'generic' };
    };
    const user = userEvent.setup();
    const { container } = render(<ReleaseHold transferId={ID} action={action} />);
    const first = keyOf(container);
    await submit(user);
    expect(screen.getByText(/could not release/i)).toBeTruthy();
    expect(keyOf(container)).not.toBe(first);
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Release transfer' }));
    });
    expect(seen).toHaveLength(2);
    expect(seen[1]).not.toBe(seen[0]);
  });

  it('shows the success text after a release', async () => {
    const action: ReleaseAction = async () => ({ error: null, released: true });
    const user = userEvent.setup();
    render(<ReleaseHold transferId={ID} action={action} />);
    await submit(user);
    expect(screen.getByText('Released. The transfer is moving on to the bank.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Release transfer' })).toBeNull();
  });
});
