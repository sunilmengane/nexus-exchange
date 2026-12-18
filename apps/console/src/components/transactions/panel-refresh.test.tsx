// story: T3-03 · screen: T02 drawer · the panel re-reads itself until the transfer is finished.
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PanelRefresh } from './panel-refresh';

const ID = '7fc5c999-4423-4e7d-8ba2-b3f00ad218aa';
const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const tick = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe('PanelRefresh (T3-03)', () => {
  it('refreshes every 3 seconds while the transfer is not finished', () => {
    render(<PanelRefresh active transferId={ID} />);
    tick(2_999);
    expect(refresh).not.toHaveBeenCalled();
    tick(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    tick(6_000);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('stops once the transfer is finished', () => {
    const view = render(<PanelRefresh active transferId={ID} />);
    tick(3_000);
    view.rerender(<PanelRefresh active={false} transferId={ID} />);
    tick(30_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does nothing for a finished transfer from the start', () => {
    render(<PanelRefresh active={false} transferId={ID} />);
    tick(30_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('stops when the panel closes', () => {
    const view = render(<PanelRefresh active transferId={ID} />);
    view.unmount();
    tick(30_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('marks each tick as a background re-read of this transfer', () => {
    render(<PanelRefresh active transferId={ID} />);
    tick(3_000);
    expect(document.cookie).toContain(`nx-bg-refresh=${ID}`);
  });

  it('gives up after 10 minutes', () => {
    render(<PanelRefresh active transferId={ID} />);
    tick(10 * 60_000 + 30_000);
    expect(refresh.mock.calls.length).toBeLessThanOrEqual(200);
    const at10 = refresh.mock.calls.length;
    tick(60_000);
    expect(refresh).toHaveBeenCalledTimes(at10);
    expect(at10).toBeGreaterThanOrEqual(199);
  });

  it('skips ticks while the tab is hidden and catches up when it shows', () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    render(<PanelRefresh active transferId={ID} />);
    tick(9_000);
    expect(refresh).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    tick(3_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
