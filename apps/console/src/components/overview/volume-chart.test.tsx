// story: T1-01 · screen: T01 volume chart: clean ticks, keyboard access, table view
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { VolumeChart, niceStep, type VolumePoint } from './volume-chart';

afterEach(cleanup);

const points: VolumePoint[] = [
  { date: '2026-11-24', volume: { minor: 3_000_000n, currency: 'GBP' } },
  { date: '2026-11-25', volume: { minor: 5_250_075n, currency: 'GBP' } },
  { date: '2026-11-26', volume: { minor: 4_000_000n, currency: 'GBP' } },
];

describe('niceStep', () => {
  it('picks clean, whole-number steps that cover the maximum in four ticks', () => {
    expect(niceStep(5_250_075)).toBe(2_000_000); // ticks £0, £20k … £80k
    expect(niceStep(6_000_000)).toBe(2_000_000);
    expect(niceStep(9)).toBe(3); // 2.5 rounded up: minor units are whole
    expect(niceStep(0)).toBe(1);
  });
});

describe('VolumeChart', () => {
  it('is a focusable, named group with a keyboard hint', () => {
    render(<VolumeChart points={points} />);
    const chart = screen.getByRole('group', {
      name: 'Daily volume chart, 3 days from 24 Nov to 26 Nov',
    });
    expect(chart.getAttribute('tabindex')).toBe('0');
    expect(chart.getAttribute('aria-describedby')).toBeTruthy();
  });

  it('reads each day with the arrow keys, value first', async () => {
    render(<VolumeChart points={points} />);
    screen.getByRole('group', { name: /Daily volume chart/ }).focus();
    await userEvent.keyboard('{End}');
    expect(screen.getByRole('status').textContent).toBe('£40,000.0026 Nov');
    await userEvent.keyboard('{ArrowLeft}');
    expect(screen.getByRole('status').textContent).toBe('£52,500.7525 Nov');
    await userEvent.keyboard('{Home}');
    expect(screen.getByRole('status').textContent).toBe('£30,000.0024 Nov');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('clears the readout when focus leaves', async () => {
    render(<VolumeChart points={points} />);
    const chart = screen.getByRole('group', { name: /Daily volume chart/ });
    chart.focus();
    await userEvent.keyboard('{End}');
    fireEvent.blur(chart);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('offers every value in a table, exactly', () => {
    render(<VolumeChart points={points} />);
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      '24 Nov£30,000.00',
      '25 Nov£52,500.75',
      '26 Nov£40,000.00',
    ]);
  });
});
