// story: P19-05 · 23 §1 MoneyInput, RateDisplay, QuoteBreakdown, CountdownTimer · BR-MN-01..04
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CountdownTimer,
  Label,
  MoneyInput,
  MoneyText,
  QuoteBreakdown,
  RateDisplay,
  formatRemaining,
} from '../index';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('MoneyText and RateDisplay', () => {
  it('formats API string amounts exactly, with tabular figures', () => {
    render(<MoneyText minor="58113600" currency="NGN" />);
    const amount = screen.getByText('₦581,136.00');
    expect(amount.className).toContain('tabular-nums');
  });

  it('formats bigint amounts beyond Number.MAX_SAFE_INTEGER without drift', () => {
    render(<MoneyText minor={900719925474099312n} currency="GBP" />);
    expect(screen.getByText('£9,007,199,254,740,993.12')).toBeTruthy();
  });

  it('truncates the shown rate and lets the sentence come from i18n', () => {
    render(
      <RateDisplay rate="1937.129" decimals={2}>
        {(r) => `1 GBP = ${r} NGN`}
      </RateDisplay>,
    );
    expect(screen.getByText('1 GBP = 1,937.12 NGN')).toBeTruthy();
  });
});

describe('QuoteBreakdown', () => {
  it('is a description list, so each value is read with its label', () => {
    render(
      <QuoteBreakdown
        rows={[
          { id: 'send', label: 'You send', value: '£300.00' },
          { id: 'fee', label: 'Fee', value: '£2.40' },
        ]}
        totalLabel="Total to pay"
        totalValue="£302.40"
      />,
    );
    expect(screen.getAllByRole('term').map((el) => el.textContent)).toEqual([
      'You send',
      'Fee',
      'Total to pay',
    ]);
    expect(screen.getAllByRole('definition').map((el) => el.textContent)).toEqual([
      '£300.00',
      '£2.40',
      '£302.40',
    ]);
  });
});

function ControlledMoneyInput({ onMinor }: { onMinor: (minor: bigint | null) => void }) {
  const [text, setText] = useState('');
  return (
    <>
      <Label htmlFor="send">You send</Label>
      <MoneyInput
        id="send"
        currency="GBP"
        symbol="£"
        value={text}
        invalidMessage="Enter an amount like 300 or 300.50"
        onValueChange={(next, minor) => {
          setText(next);
          onMinor(minor);
        }}
      />
    </>
  );
}

describe('MoneyInput', () => {
  it('is labelled, opens the decimal keypad, and reports exact minor units', async () => {
    const onMinor = vi.fn();
    render(<ControlledMoneyInput onMinor={onMinor} />);
    const input = screen.getByLabelText('You send');
    expect(input.getAttribute('inputmode')).toBe('decimal');
    await userEvent.type(input, '1,250.5');
    expect(onMinor).toHaveBeenLastCalledWith(125050n);
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('flags over-precise input instead of rounding it, and links the message', async () => {
    const onMinor = vi.fn();
    render(<ControlledMoneyInput onMinor={onMinor} />);
    const input = screen.getByLabelText('You send');
    await userEvent.type(input, '3.005');
    expect(onMinor).toHaveBeenLastCalledWith(null);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const message = screen.getByRole('alert');
    expect(message.textContent).toBe('Enter an amount like 300 or 300.50');
    expect(input.getAttribute('aria-describedby')).toBe(message.id);
  });

  it('treats an empty field as "no amount yet", not as an error', async () => {
    const onMinor = vi.fn();
    render(<ControlledMoneyInput onMinor={onMinor} />);
    const input = screen.getByLabelText('You send');
    await userEvent.type(input, '5');
    await userEvent.clear(input);
    expect(onMinor).toHaveBeenLastCalledWith(null);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('CountdownTimer (quote lock, rule 8)', () => {
  it('formats remaining time, rounding partial seconds up', () => {
    expect(formatRemaining(15 * 60 * 1000)).toBe('15:00');
    expect(formatRemaining(59_001)).toBe('1:00');
    expect(formatRemaining(-5)).toBe('0:00');
  });

  it('counts down and calls onExpire exactly once', () => {
    vi.useFakeTimers();
    let clock = 0;
    const onExpire = vi.fn();
    render(
      <CountdownTimer expiresAt={new Date(2000)} now={() => clock} onExpire={onExpire}>
        {(time, expired) => (expired ? 'expired' : `locked for ${time}`)}
      </CountdownTimer>,
    );
    expect(screen.getAllByText('locked for 0:02').length).toBeGreaterThan(0);
    act(() => {
      clock = 1000;
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getAllByText('locked for 0:01').length).toBeGreaterThan(0);
    act(() => {
      clock = 5000;
      vi.advanceTimersByTime(4000);
    });
    expect(screen.getAllByText('expired').length).toBeGreaterThan(0);
    expect(onExpire).toHaveBeenCalledOnce();
  });

  it('does not announce every second, only on the minute and at expiry', () => {
    vi.useFakeTimers();
    const clock = 0;
    const { container } = render(
      <CountdownTimer expiresAt={new Date(15 * 60 * 1000 - 1000)} now={() => clock}>
        {(time) => `locked for ${time}`}
      </CountdownTimer>,
    );
    const live = container.querySelector('[aria-live="polite"]');
    expect(live?.textContent).toBe(''); // 14:59 is not announced
  });
});
