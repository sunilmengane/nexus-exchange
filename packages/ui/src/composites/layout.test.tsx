// story: P19-05 · 23 §1 layout composites and data-view states: behaviour and accessibility
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EmptyState,
  ErrorState,
  ForbiddenState,
  IconTile,
  InitialsAvatar,
  ListRow,
  LoadingRows,
  PageHeader,
  StaleBanner,
  StatCard,
  StatusChip,
} from '../index';

afterEach(cleanup);

describe('PageHeader', () => {
  it('gives each page exactly one level-1 heading, with its actions', () => {
    render(
      <PageHeader title="Send money" description="To Nigeria" actions={<button>Help</button>} />,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Send money' })).toBeTruthy();
    expect(screen.getByText('To Nigeria')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Help' })).toBeTruthy();
  });
});

describe('StatCard', () => {
  it('hides trend arrows from screen readers (the change text carries the meaning)', () => {
    render(
      <StatCard
        label="Volume sent"
        value="£1.41M"
        trend="up"
        change="11.8%"
        caption=" vs last month"
      />,
    );
    expect(screen.getByText('▲', { exact: false }).getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByText('11.8%', { exact: false }).className).toContain('text-success');
  });

  it('colours a fall as destructive', () => {
    render(<StatCard label="Success rate" value="97.1%" trend="down" change="0.4 pts" />);
    expect(screen.getByText('0.4 pts', { exact: false }).className).toContain('text-destructive');
  });
});

describe('ListRow, IconTile, StatusChip, InitialsAvatar', () => {
  it('renders a row with title, detail and trailing content; decorations are hidden', () => {
    render(
      <ListRow
        leading={<IconTile tone="warning">!</IconTile>}
        title="3 transfers on hold"
        detail="Oldest waiting 2 h 10 min"
        trailing={<StatusChip tone="warning">Under review</StatusChip>}
      />,
    );
    expect(screen.getByText('3 transfers on hold')).toBeTruthy();
    expect(screen.getByText('Oldest waiting 2 h 10 min')).toBeTruthy();
    expect(screen.getByText('!').getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByText('Under review').className).toContain('bg-tone-warning-bg');
  });

  it('builds initials from the first two names', () => {
    render(<InitialsAvatar name="Ngozi  Chiamaka Adeyemi" />);
    expect(screen.getByText('NC')).toBeTruthy();
  });
});

describe('data-view states (23 §1)', () => {
  it('error: announced, with a retry that works', async () => {
    const onRetry = vi.fn();
    render(<ErrorState title="Something went wrong" retryLabel="Try again" onRetry={onRetry} />);
    expect(screen.getByRole('alert').textContent).toContain('Something went wrong');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('error without a retry handler shows no dead button', () => {
    render(<ErrorState title="Something went wrong" retryLabel="Try again" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('empty: title, body and call to action', () => {
    render(
      <EmptyState
        title="No recipients yet"
        body="Add someone to send money"
        action={<a href="/recipients/new">Add</a>}
      />,
    );
    expect(screen.getByText('No recipients yet')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Add' })).toBeTruthy();
  });

  it('permission denied and stale data are announced politely', () => {
    render(
      <>
        <ForbiddenState title="You don't have access to this" />
        <StaleBanner>Rates are 5 minutes old</StaleBanner>
      </>,
    );
    const statuses = screen.getAllByRole('status').map((el) => el.textContent);
    expect(statuses).toEqual(["You don't have access to this", 'Rates are 5 minutes old']);
  });

  it('loading: one labelled status for the whole skeleton', () => {
    render(<LoadingRows rows={3} label="Loading transfers" />);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status', { name: 'Loading transfers' })).toBeTruthy();
  });
});
