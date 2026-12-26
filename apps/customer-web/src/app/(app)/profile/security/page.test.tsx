// story: C2-06 · screen: /profile/security (23 route map) · 11 §3.2 GET /me/sessions · The devices a
// customer is signed in on, which one is this one, and the buttons the API allows.
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { a11yProblems } from '../../../../lib/test/a11y';
import SecurityPage from './page';

const source = vi.hoisted(() => ({ listSessions: vi.fn() }));
vi.mock('../../../../lib/api/sessions-source', () => source);
vi.mock('./actions', () => ({ endSession: vi.fn(), endAllSessions: vi.fn() }));
afterEach(cleanup);

const session = (over: Record<string, unknown>) => ({
  id: '00000000-0000-4000-8000-000000000001',
  current: false,
  browser: 'Chrome',
  os: 'Windows',
  deviceType: 'DESKTOP',
  createdAt: '2026-12-20T09:00:00Z',
  lastActiveAt: '2026-12-25T09:00:00Z',
  actions: ['END'],
  ...over,
});

describe('Security page (C2-06)', () => {
  it('lists the sessions with this device marked, and a button only where the API allows one', async () => {
    source.listSessions.mockResolvedValue({
      idleTimeoutMinutes: 15,
      data: [
        session({ id: '00000000-0000-4000-8000-00000000000a', current: true, actions: [] }),
        session({
          id: '00000000-0000-4000-8000-00000000000b',
          browser: 'Safari',
          os: 'iOS',
          deviceType: 'MOBILE',
        }),
        session({
          id: '00000000-0000-4000-8000-00000000000c',
          browser: null,
          os: null,
          deviceType: 'UNKNOWN',
        }),
      ],
    });
    const { container } = render(await SecurityPage());
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]?.textContent).toContain('Chrome on Windows');
    expect(rows[0]?.textContent).toContain('This device');
    expect(within(rows[0] as HTMLElement).queryByRole('button')).toBeNull();
    expect(rows[1]?.textContent).toContain('Safari on iOS');
    expect(
      within(rows[1] as HTMLElement).getByRole('button', { name: 'Log out Safari on iOS' }),
    ).toBeTruthy();
    expect(rows[2]?.textContent).toContain('Unknown device');
    expect(screen.getByRole('button', { name: 'Log out everywhere' })).toBeTruthy();
    // BR-SE-01 is explained with the setting's value, not a fixed number.
    expect(container.textContent).toContain('15 minutes');
    expect(a11yProblems(container)).toEqual([]);
  });

  it('with only this device there is nothing else to end', async () => {
    source.listSessions.mockResolvedValue({
      idleTimeoutMinutes: 30,
      data: [session({ current: true, actions: [] })],
    });
    const { container } = render(await SecurityPage());
    expect(screen.queryByRole('button', { name: /^Log out .* on / })).toBeNull();
    expect(container.textContent).toContain('30 minutes');
  });
});
