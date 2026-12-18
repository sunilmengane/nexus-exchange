// story: C11-01 · screen: W01 shell · the "sample data" note shows only when the data is sample.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CustomerShell } from './customer-shell';

vi.mock('next/navigation', () => ({ usePathname: () => '/home' }));
afterEach(cleanup);

const person = { name: 'Ada Person', initials: 'AP', role: 'Personal' };

describe('customer shell', () => {
  it('says the data is sample only when it is', () => {
    const { rerender } = render(
      <CustomerShell person={person} sample={false}>
        x
      </CustomerShell>,
    );
    expect(screen.queryByText('Sample people and amounts')).toBeNull();
    expect(screen.getAllByText('Ada Person').length).toBeGreaterThan(0);
    rerender(
      <CustomerShell person={person} sample>
        x
      </CustomerShell>,
    );
    expect(screen.getAllByText('Sample people and amounts').length).toBeGreaterThan(0);
  });
});
