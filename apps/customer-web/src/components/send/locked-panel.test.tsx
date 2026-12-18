// story: C7-07, C8-05 · screen: W02 after "Confirm and pay" · rule 14
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { CreatedTransfer, PayInMethod } from '../../lib/api/schemas';
import { LockedPanel } from './locked-panel';

const ID = '6b1f6f2e-1c1d-4c55-9a43-0f6a2b1f1c01';
const transfer = {
  id: ID,
  ref: 'NX-261216-7KQ2MZ',
  customerStatus: {
    label: 'waitingForPayment',
    tone: 'warning',
    needsCustomer: true,
    terminal: false,
  },
  recipient: { name: 'Mama Adebayo', country: 'NG', bankName: 'GTBank', accountLast4: '6785' },
  actions: ['PAY', 'CANCEL'],
  quote: { total: { minor: 50300n, currency: 'GBP' } },
  lockExpiresAt: new Date(Date.now() + 900_000).toISOString(),
} as unknown as CreatedTransfer;

const renderPanel = (method: PayInMethod) =>
  render(<LockedPanel transfer={transfer} payInMethod={method} onStartAgain={() => {}} />);

afterEach(cleanup);

describe('locked panel: Pay', () => {
  it('Pay by card goes to the card page for this transfer', () => {
    renderPanel('CARD');
    const link = screen.getByRole('link', { name: /Pay by card · £503\.00/ });
    expect(link.getAttribute('href')).toBe(
      `/send/pay/card?transfer=${ID}&total=50300&to=Mama+Adebayo`,
    );
    expect(screen.getByRole('button', { name: 'Cancel transfer' })).toBeTruthy();
  });

  it.each([
    ['OPEN_BANKING', /Continue to your bank/],
    ['WALLET', /Pay from wallet/],
  ] as const)('%s still says payments are not available', async (method, name) => {
    renderPanel(method);
    await userEvent.setup().click(screen.getByRole('button', { name }));
    expect(screen.getByText(/Payments aren't connected in this preview/)).toBeTruthy();
  });
});
