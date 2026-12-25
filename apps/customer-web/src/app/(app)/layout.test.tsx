// story: C11-01 · screen: W01 shell · the shell must survive a profile it cannot read: a layout
// error would take every signed-in page down with it.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SignedInLayout from './layout';

const source = vi.hoisted(() => ({ getProfile: vi.fn() }));
vi.mock('../../lib/api/account-source', () => source);
const sessions = vi.hoisted(() => ({ getIdleTimeoutMinutes: vi.fn(async () => 15) }));
vi.mock('../../lib/api/sessions-source', () => sessions);
vi.mock('../../components/session/idle-guard', () => ({
  IdleGuard: ({ timeoutMinutes }: { timeoutMinutes: number }) => (
    <p data-testid="idle-guard">{timeoutMinutes}</p>
  ),
}));
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof import('next/navigation')>()),
  usePathname: () => '/home',
}));
afterEach(cleanup);

const show = async () => render(await SignedInLayout({ children: <p>page</p> }));

describe('signed-in layout', () => {
  it("shows the customer's name and initials", async () => {
    source.getProfile.mockResolvedValue({ customerType: 'PERSONAL', displayName: 'Ada Person' });
    await show();
    expect(screen.getByText('Ada Person')).toBeTruthy();
    expect(screen.getByText('AP')).toBeTruthy();
  });

  it('falls back to a neutral label when the profile cannot be read', async () => {
    source.getProfile.mockRejectedValue(new Error('/v1/me/profile answered 500'));
    await show();
    expect(screen.getByText('My account')).toBeTruthy();
    expect(screen.getByText('MA')).toBeTruthy();
    expect(screen.getByText('page')).toBeTruthy();
  });

  it('C2-08 guards every signed-in page with the idle time the API gives', async () => {
    source.getProfile.mockResolvedValue({ customerType: 'PERSONAL', displayName: 'Ada Person' });
    sessions.getIdleTimeoutMinutes.mockResolvedValue(30);
    await show();
    expect(screen.getByTestId('idle-guard').textContent).toBe('30');
  });

  it('lets a redirect to sign-in through', async () => {
    const { redirect } = await import('next/navigation');
    source.getProfile.mockImplementation(async () => redirect('/login?ended=1'));
    await expect(show()).rejects.toMatchObject({
      digest: expect.stringContaining('/login?ended=1'),
    });
  });
});
