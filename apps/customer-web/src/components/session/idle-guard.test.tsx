// story: C2-08, C2-06 · screen: W01 · BR-SE-01 · WCAG 2.2.1 (timing adjustable) · The website signs
// a customer out after security.sesscust_web idle minutes, with a warning a minute before.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { a11yProblems } from '../../lib/test/a11y';
import { ACTIVITY_KEY, IdleGuard, SHARE_EVERY_MS } from './idle-guard';

const MIN = 60_000;
let signOut: ReturnType<typeof vi.fn<() => void>>;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  signOut = vi.fn<() => void>();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const warning = () => screen.queryByRole('alertdialog');
const show = (minutes = 15) => render(<IdleGuard timeoutMinutes={minutes} onSignOut={signOut} />);

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

describe('IdleGuard (C2-08)', () => {
  it('C2-08 the warning shows 60 s before sign-out and "Stay signed in" resets the timer', () => {
    show();
    advance(14 * MIN - 1_000);
    expect(warning()).toBeNull();
    advance(1_000);
    const dialog = warning();
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('Are you still there?');
    expect(dialog?.textContent).toContain('60 seconds');
    // Focus moves into the dialog, onto the safe choice.
    const stay = screen.getByRole('button', { name: 'Stay signed in' });
    expect(document.activeElement).toBe(stay);
    advance(10_000);
    expect(dialog?.textContent).toContain('50 seconds');

    fireEvent.click(stay);
    expect(warning()).toBeNull();
    // A whole new period from now: no warning until 14 minutes later.
    advance(14 * MIN - 1_000);
    expect(warning()).toBeNull();
    expect(signOut).not.toHaveBeenCalled();
    advance(1_000);
    expect(warning()).not.toBeNull();
  });

  it('after 15 idle minutes the website signs out', () => {
    show();
    advance(15 * MIN - 1);
    expect(signOut).not.toHaveBeenCalled();
    advance(1);
    expect(signOut).toHaveBeenCalledTimes(1);
    advance(15 * MIN);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('takes its time from the setting it is given (never a fixed 15)', () => {
    show(5);
    advance(4 * MIN);
    expect(warning()).not.toBeNull();
    advance(MIN);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a key press', () => fireEvent.keyDown(document, { key: 'a' })],
    ['a pointer', () => fireEvent.pointerDown(document)],
    ['scrolling', () => fireEvent.scroll(window)],
  ])('%s resets the timer', (_, touch) => {
    show();
    advance(10 * MIN);
    touch();
    advance(10 * MIN);
    expect(warning()).toBeNull();
    expect(signOut).not.toHaveBeenCalled();
    advance(5 * MIN);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('activity in another tab of the website resets it too', () => {
    show();
    advance(10 * MIN);
    act(() => {
      localStorage.setItem(ACTIVITY_KEY, String(Date.now()));
      window.dispatchEvent(new StorageEvent('storage', { key: ACTIVITY_KEY }));
    });
    advance(10 * MIN);
    expect(signOut).not.toHaveBeenCalled();
  });

  it('coming back to the tab counts as activity before the time is up', () => {
    show();
    advance(10 * MIN);
    setVisibility('hidden');
    advance(MIN);
    setVisibility('visible');
    advance(10 * MIN);
    expect(signOut).not.toHaveBeenCalled();
  });

  it('coming back after the time is up signs out (background timers may not have run)', () => {
    show();
    setVisibility('hidden');
    // The browser held the timers back while the tab was hidden.
    vi.setSystemTime(Date.now() + 16 * MIN);
    setVisibility('visible');
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('ordinary activity does not dismiss the warning: only an explicit choice does', () => {
    show();
    advance(14 * MIN);
    fireEvent.pointerDown(document);
    expect(warning()).not.toBeNull();
    advance(MIN);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('"Log out now" signs out at once', () => {
    show();
    advance(14 * MIN);
    fireEvent.click(screen.getByRole('button', { name: 'Log out now' }));
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('the warning is an accessible modal dialog that keeps focus inside', () => {
    const page = show();
    advance(14 * MIN);
    const dialog = warning();
    // Modal: the page behind is hidden from assistive technology while it is open.
    expect(page.container.getAttribute('aria-hidden')).toBe('true');
    expect(dialog?.getAttribute('aria-labelledby')).toBeTruthy();
    expect(dialog?.getAttribute('aria-describedby')).toBeTruthy();
    expect(a11yProblems(document.body)).toEqual([]);
    // Radix FocusScope traps focus: from the last button, Tab wraps to the first.
    const buttons = screen.getAllByRole('button');
    const last = buttons.at(-1);
    last?.focus();
    fireEvent.keyDown(last as HTMLElement, { key: 'Tab' });
    expect(dialog?.contains(document.activeElement)).toBe(true);
  });

  it('BR-SE-01 a tab reopened after the timeout is signed out at once', () => {
    // The browser was closed 16 minutes after the last activity: no timer ran meanwhile.
    localStorage.setItem(ACTIVITY_KEY, String(Date.now() - 16 * MIN));
    show();
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('a tab reopened inside the timeout carries on, and opening it counts as activity', () => {
    localStorage.setItem(ACTIVITY_KEY, String(Date.now() - 10 * MIN));
    show();
    expect(signOut).not.toHaveBeenCalled();
    expect(localStorage.getItem(ACTIVITY_KEY)).toBe(String(Date.now()));
  });

  it('signing in starts a new period: with no stored time the guard stores one', () => {
    show();
    expect(localStorage.getItem(ACTIVITY_KEY)).toBe(String(Date.now()));
    expect(signOut).not.toHaveBeenCalled();
  });

  it('signing out (idle or "Log out now") clears the stored time', () => {
    show();
    advance(15 * MIN);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(ACTIVITY_KEY)).toBeNull();
  });

  it('scrolling shares its time with the other tabs at most every few seconds', () => {
    show();
    const writes = vi.spyOn(Storage.prototype, 'setItem');
    try {
      advance(1_000);
      for (let i = 0; i < 20; i += 1) {
        fireEvent.scroll(window);
        fireEvent.wheel(window);
        advance(100);
      }
      // 2 seconds of scrolling after a write at mount: nothing written yet.
      expect(writes.mock.calls.filter(([key]) => key === ACTIVITY_KEY)).toHaveLength(0);
      advance(SHARE_EVERY_MS);
      fireEvent.scroll(window);
      expect(writes.mock.calls.filter(([key]) => key === ACTIVITY_KEY)).toHaveLength(1);
    } finally {
      writes.mockRestore();
    }
    // This tab still counted every scroll: the period runs from the last one.
    advance(15 * MIN - 1_000);
    expect(signOut).not.toHaveBeenCalled();
  });

  it('Escape in the warning means "Stay signed in"', () => {
    show();
    advance(14 * MIN);
    const dialog = warning();
    expect(dialog).not.toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(warning()).toBeNull();
    expect(signOut).not.toHaveBeenCalled();
    advance(14 * MIN - 1_000);
    expect(warning()).toBeNull();
    advance(1_000);
    expect(warning()).not.toBeNull();
  });
});
