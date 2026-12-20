// story: P1-03 · OQ-72, OQ-80 · The step-up code entry both websites show on 403 STEP_UP_REQUIRED.
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StepUpForm } from './step-up';
import { challengeOf, stepUpResultOf, type StepUpResult } from './step-up-result';

afterEach(cleanup);

function setup(answers: StepUpResult[]) {
  const verify = vi.fn(async () => answers.shift() ?? ({ kind: 'error' } as StepUpResult));
  const onVerified = vi.fn();
  const onCancel = vi.fn();
  const onRestart = vi.fn();
  render(
    <StepUpForm
      verify={verify}
      onVerified={onVerified}
      onCancel={onCancel}
      onRestart={onRestart}
    />,
  );
  return { verify, onVerified, onCancel, onRestart, user: userEvent.setup() };
}

describe('StepUpForm', () => {
  it('sends a 6-digit code and hands the token on', async () => {
    const { verify, onVerified, user } = setup([{ kind: 'ok', token: 'tok-1' }]);
    await user.type(screen.getByLabelText('6-digit code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(verify).toHaveBeenCalledWith('123456');
    expect(onVerified).toHaveBeenCalledWith('tok-1');
  });

  it('does not send something that is not 6 digits', async () => {
    const { verify, user } = setup([]);
    await user.type(screen.getByLabelText('6-digit code'), '12ab');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(verify).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('did not work');
  });

  it('a wrong code says how many tries are left and clears the field', async () => {
    const { onVerified, user } = setup([{ kind: 'wrong', remaining: 3 }]);
    const field = screen.getByLabelText('6-digit code') as HTMLInputElement;
    await user.type(field, '000000');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect((await screen.findByRole('alert')).textContent).toContain('You have 3 tries left');
    expect(field.value).toBe('');
    expect(onVerified).not.toHaveBeenCalled();
  });

  it('a dead challenge offers a new code instead of another try', async () => {
    const { onRestart, user } = setup([{ kind: 'dead' }]);
    await user.type(screen.getByLabelText('6-digit code'), '000000');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect((await screen.findByRole('alert')).textContent).toContain('can no longer be used');
    expect(screen.queryByLabelText('6-digit code')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Send a new code' }));
    expect(onRestart).toHaveBeenCalledTimes(1);
  });

  it('M6 when the challenge dies, focus moves to Send a new code (the input it was in is gone)', async () => {
    const { user } = setup([{ kind: 'dead' }]);
    await user.type(screen.getByLabelText('6-digit code'), '000000');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    const restart = await screen.findByRole('button', { name: 'Send a new code' });
    expect(document.activeElement).toBe(restart);
  });

  it('can be cancelled', async () => {
    const { onCancel, user } = setup([]);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('stepUpResultOf and challengeOf', () => {
  it('map the API answers', () => {
    expect(stepUpResultOf(200, { token: 't', expiresAt: 'x' })).toEqual({ kind: 'ok', token: 't' });
    expect(stepUpResultOf(400, { remainingAttempts: 2 })).toEqual({ kind: 'wrong', remaining: 2 });
    expect(stepUpResultOf(400, {})).toEqual({ kind: 'wrong', remaining: null });
    expect(stepUpResultOf(429, {})).toEqual({ kind: 'dead' });
    expect(stepUpResultOf(404, {})).toEqual({ kind: 'dead' });
    expect(stepUpResultOf(500, {})).toEqual({ kind: 'error' });
    expect(stepUpResultOf(200, {})).toEqual({ kind: 'error' });
  });

  it('challengeOf finds the challenge only in a STEP_UP_REQUIRED problem', () => {
    expect(challengeOf(403, { code: 'STEP_UP_REQUIRED', challengeId: 'c-1' })).toBe('c-1');
    expect(challengeOf(403, { code: 'FORBIDDEN' })).toBeNull();
    expect(challengeOf(401, { code: 'STEP_UP_REQUIRED', challengeId: 'c-1' })).toBeNull();
    expect(challengeOf(403, null)).toBeNull();
  });
});
