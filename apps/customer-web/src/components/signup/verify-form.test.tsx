// story: C2-01 AC2 · screen: M03 · BR-SE-02 · The code step: one code at a time, and a new code can
// be asked for only 60 seconds after the last one was sent.
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VerifyForm } from './verify-form';

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: false, now: 1_000_000 }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('VerifyForm (M03)', () => {
  it('BR-SE-02 the resend button stays disabled for 60 s after a code was sent', () => {
    render(
      <VerifyForm
        channel="SMS"
        destination="+44 7700 •••123"
        sentAt={1_000_000 - 20_000}
        verify={vi.fn(async () => ({}))}
        resend={vi.fn(async () => ({}))}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Enter the code' })).toBeTruthy();
    expect(screen.getByText(/We texted it to \+44 7700 •••123/)).toBeTruthy();
    const resend = screen.getByRole('button', { name: /Resend code/ });
    expect((resend as HTMLButtonElement).disabled).toBe(true);
    expect(resend.textContent).toContain('0:40');
    act(() => vi.advanceTimersByTime(40_000));
    expect((resend as HTMLButtonElement).disabled).toBe(false);
  });

  it('says where the email code went', () => {
    render(
      <VerifyForm
        channel="EMAIL"
        destination="a•••@mail.test"
        sentAt={0}
        verify={vi.fn(async () => ({}))}
        resend={vi.fn(async () => ({}))}
      />,
    );
    expect(screen.getByText(/We emailed it to a•••@mail.test/)).toBeTruthy();
  });

  it('the wait comes from the API setting', () => {
    render(
      <VerifyForm
        channel="EMAIL"
        destination="a•••@mail.test"
        sentAt={1_000_000 - 20_000}
        resendSeconds={30}
        verify={vi.fn(async () => ({}))}
        resend={vi.fn(async () => ({}))}
      />,
    );
    expect(screen.getByRole('button', { name: /Resend code/ }).textContent).toContain('0:10');
  });
});
