// story: T3-02 · SidePanel: named dialog, closes on Escape and the close button, returns focus
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SidePanel } from './side-panel';

afterEach(cleanup);

function renderPanel(onClose = vi.fn(), returnFocus?: () => HTMLElement | null) {
  render(
    <>
      <a href="#row" data-testid="row">
        Row
      </a>
      <SidePanel
        title="NX-261127-48190D"
        description="Today 10:28 · Open Banking"
        aside={<span>Payout failed</span>}
        closeLabel="Close"
        onClose={onClose}
        {...(returnFocus ? { returnFocus } : {})}
      >
        <p>Body</p>
      </SidePanel>
    </>,
  );
  return onClose;
}

describe('SidePanel', () => {
  it('is a dialog named by its title and described by its subtitle', () => {
    renderPanel();
    const dialog = screen.getByRole('dialog', { name: 'NX-261127-48190D' });
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByText('Today 10:28 · Open Banking')).toBeTruthy();
    expect(screen.getByText('Body')).toBeTruthy();
  });

  it('closes with the close button and with Escape', async () => {
    const onClose = renderPanel();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();

    cleanup();
    const onEscape = renderPanel();
    await userEvent.keyboard('{Escape}');
    expect(onEscape).toHaveBeenCalledTimes(1);
  });

  it('moves focus to the element returnFocus names after closing', async () => {
    renderPanel(vi.fn(), () => screen.getByTestId('row'));
    await userEvent.keyboard('{Escape}');
    expect(document.activeElement).toBe(screen.getByTestId('row'));
  });
});
