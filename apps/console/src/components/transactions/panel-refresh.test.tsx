// story: T3-03 · screen: T02 drawer · the panel re-reads itself until the transfer is finished.
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PanelRefresh } from './panel-refresh';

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
    render(<PanelRefresh active />);
    tick(2_999);
    expect(refresh).not.toHaveBeenCalled();
    tick(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    tick(6_000);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('stops once the transfer is finished', () => {
    const view = render(<PanelRefresh active />);
    tick(3_000);
    view.rerender(<PanelRefresh active={false} />);
    tick(30_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does nothing for a finished transfer from the start', () => {
    render(<PanelRefresh active={false} />);
    tick(30_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('stops when the panel closes', () => {
    const view = render(<PanelRefresh active />);
    view.unmount();
    tick(30_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('skips ticks while the tab is hidden and catches up when it shows', () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    render(<PanelRefresh active />);
    tick(9_000);
    expect(refresh).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    tick(3_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
