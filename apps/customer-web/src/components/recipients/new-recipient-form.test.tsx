// story: C6-02, P1-03 · screens M10 · OQ-72 · Adding a recipient asks for the emailed step-up code,
// then saves once with the token and the same Idempotency-Key.
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NewRecipientForm } from './new-recipient-form';

const push = vi.fn();
const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh }) }));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let saves: Request[];

beforeEach(() => {
  saves = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/recipients/name-enquiry') {
        return json({ status: 'FOUND', accountName: 'AMAKA OKAFOR' });
      }
      if (url === '/api/recipients') {
        saves.push(new Request('http://test/save', init));
        return saves.length === 1
          ? json({ code: 'STEP_UP_REQUIRED', challengeId: 'c-9', methods: ['otp'] }, 403)
          : json({ id: 'r-1' }, 201);
      }
      if (url === '/api/step-up/c-9/verify') return json({ token: 'step-token-9', expiresAt: 'x' });
      return json({ code: 'NOT_FOUND' }, 404);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockReset();
  refresh.mockReset();
});

describe('NewRecipientForm step-up (OQ-72)', () => {
  it('asks for the code after Save, then saves once with the token and the same key', async () => {
    render(<NewRecipientForm banks={[{ code: '058', name: 'GTBank' }]} />);
    const user = userEvent.setup();
    await user.type(
      screen.getByLabelText('Their full name, as on their bank account'),
      'Amaka Okafor',
    );
    await user.selectOptions(screen.getByLabelText('Bank'), '058');
    await user.type(screen.getByLabelText('Account number'), '0123456785');
    await screen.findByText(/AMAKA OKAFOR/);
    await user.click(screen.getByRole('button', { name: /^Save/ }));

    expect(await screen.findByRole('heading', { name: 'Confirm it is you' })).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('6-digit code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    await vi.waitFor(() => expect(push).toHaveBeenCalledWith('/recipients'));
    expect(saves).toHaveLength(2);
    expect(saves[0]?.headers.get('x-step-up-token')).toBeNull();
    expect(saves[1]?.headers.get('x-step-up-token')).toBe('step-token-9');
    expect(saves[1]?.headers.get('idempotency-key')).toBe(saves[0]?.headers.get('idempotency-key'));
  });
});
