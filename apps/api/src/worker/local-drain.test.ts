// story: P22-03 · 08 §5.2 · EC-RT-02 · the local stand-in for the Vercel Cron safety net.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startLocalDrain } from './local-drain';

describe('startLocalDrain', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('runs the drain on the interval in mock mode', async () => {
    const run = vi.fn(() => Promise.resolve());
    const stop = startLocalDrain({ run, intervalMs: 5000, env: 'mock' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledTimes(2);

    stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('never starts outside mock mode', async () => {
    const run = vi.fn(() => Promise.resolve());
    for (const env of ['', 'live', 'sandbox']) startLocalDrain({ run, intervalMs: 5000, env });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).not.toHaveBeenCalled();
  });

  it('does not overlap a run that is still going', async () => {
    let finish = () => {};
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const stop = startLocalDrain({ run, intervalMs: 5000, env: 'mock' });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(run).toHaveBeenCalledTimes(1);

    finish();
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(2);
    stop();
  });

  it('keeps running after a failed run and logs the error name only', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const run = vi.fn(() => Promise.reject(new TypeError('tunde.a@mail.test')));
    const stop = startLocalDrain({ run, intervalMs: 5000, env: 'mock' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(log.mock.calls[0]?.[0]).toContain('TypeError');
    expect(log.mock.calls[0]?.[0]).not.toContain('mail.test');
    stop();
  });
});
