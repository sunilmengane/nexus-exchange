// story: P19-05 · app shell navigation and accessibility
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AccountChip,
  AppShell,
  NotificationsLink,
  type LinkProps,
  type NavSection,
} from '../index';

afterEach(cleanup);

const sections: NavSection[] = [
  {
    id: 'personal',
    title: 'Personal',
    items: [
      { id: 'home', label: 'Home', href: '/home', icon: <svg /> },
      { id: 'send', label: 'Send money', href: '/send', icon: <svg /> },
      {
        id: 'notifications',
        label: 'Notifications',
        href: '/notifications',
        icon: <svg />,
        count: 2,
        countLabel: '2 unread',
      },
    ],
  },
];

const labels = {
  skipToContent: 'Skip to main content',
  mainNavigation: 'Main navigation',
  openMenu: 'Open menu',
  closeMenu: 'Close menu',
};

function renderShell() {
  return render(
    <AppShell
      brand={{ name: 'Nexus Exchange', badge: 'Personal', badgeTone: 'personal' }}
      sections={sections}
      activeItemId="send"
      topbar={<span>topbar</span>}
      labels={labels}
    >
      <p>page body</p>
    </AppShell>,
  );
}

describe('AppShell', () => {
  it('marks the current page and reads counts with their meaning', () => {
    renderShell();
    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    const current = within(nav).getByRole('link', { current: 'page' });
    expect(current.textContent).toBe('Send money');
    expect(within(nav).getByRole('link', { name: /Notifications/ }).textContent).toContain(
      '2 unread',
    );
    expect(within(nav).getAllByRole('link', { current: false })).toHaveLength(2);
  });

  it('labels nav groups by their section title', () => {
    renderShell();
    expect(screen.getAllByRole('group', { name: 'Personal' }).length).toBeGreaterThan(0);
  });

  it('offers a skip link to the main region', () => {
    renderShell();
    const skip = screen.getByRole('link', { name: 'Skip to main content' });
    expect(skip.getAttribute('href')).toBe('#main');
    expect(screen.getByRole('main').id).toBe('main');
    expect(screen.getByRole('main').textContent).toBe('page body');
  });

  it('opens the mobile menu as a dialog, closes it with Escape and returns focus', async () => {
    renderShell();
    const trigger = screen.getByRole('button', { name: 'Open menu' });
    await userEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Main navigation' });
    expect(within(dialog).getByRole('link', { name: 'Home' })).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes the mobile menu when a link is chosen', async () => {
    renderShell();
    await userEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.click(within(dialog).getByRole('link', { name: 'Home' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

function TestLink({ children, ...props }: LinkProps) {
  return <a {...props}>{children}</a>;
}

describe('top bar', () => {
  it('names the notifications link and says when something is unread', () => {
    render(
      <NotificationsLink
        href="/notifications"
        label="Notifications"
        unreadLabel="2 unread"
        hasUnread
        linkComponent={TestLink}
      />,
    );
    expect(screen.getByRole('link', { name: 'Notifications, 2 unread' }).getAttribute('href')).toBe(
      '/notifications',
    );
  });

  it('does not mention unread items when there are none', () => {
    render(
      <NotificationsLink
        href="/notifications"
        label="Notifications"
        unreadLabel="0 unread"
        hasUnread={false}
        linkComponent={TestLink}
      />,
    );
    expect(screen.getByRole('link', { name: 'Notifications' })).toBeTruthy();
  });

  it('shows who is signed in without pretending to be a menu', () => {
    render(<AccountChip name="Tunde Adebayo" role="Personal" initials="TA" />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getAllByText('Tunde Adebayo').length).toBeGreaterThan(0);
  });
});
