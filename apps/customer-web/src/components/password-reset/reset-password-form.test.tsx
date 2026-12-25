// story: C2-05 · screen: /forgot-password/reset (23 route map) · The link's token stays in the URL
// fragment (never sent to a server log); the code goes to the phone; the new password follows the
// policy; done means every device is logged out and the customer logs in again.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { a11yProblems } from '../../lib/test/a11y';
import { ResetPasswordForm } from './reset-password-form';

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const done = vi.fn();

beforeEach(() => {
  window.location.hash = '#tok-123_abc';
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  done.mockReset();
  vi.unstubAllGlobals();
});

const bodyOf = (call: number) => JSON.parse(String(fetchMock.mock.calls[call]?.[1].body));

async function toSecondStep() {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 202 }));
  render(<ResetPasswordForm onDone={done} />);
  fireEvent.click(screen.getByRole('button', { name: 'Text me a code' }));
  await screen.findByLabelText('Code from the text message');
  expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/password-reset/code');
  expect(bodyOf(0)).toEqual({ token: 'tok-123_abc' });
}

function fill(code: string, password: string, confirm = password) {
  fireEvent.change(screen.getByLabelText('Code from the text message'), {
    target: { value: code },
  });
  fireEvent.change(screen.getByLabelText('New password'), { target: { value: password } });
  fireEvent.change(screen.getByLabelText('Type it again'), { target: { value: confirm } });
  fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
}

describe('ResetPasswordForm (C2-05)', () => {
  it('takes the token out of the address bar and the history once it is read', async () => {
    window.history.replaceState(null, '', '/forgot-password/reset#tok-123_abc');
    await toSecondStep();
    expect(window.location.hash).toBe('');
    expect(window.location.href).not.toContain('tok-123_abc');
    expect(window.location.pathname).toBe('/forgot-password/reset');
  });

  it('sends the code, then changes the password and goes to log in', async () => {
    await toSecondStep();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    fill('123456', 'Copper-Kettle-Mountain-42');
    await waitFor(() => expect(done).toHaveBeenCalledWith('/login?reset=1'));
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/password-reset/complete');
    expect(bodyOf(1)).toEqual({
      token: 'tok-123_abc',
      smsCode: '123456',
      newPassword: 'Copper-Kettle-Mountain-42',
    });
    expect(a11yProblems(document.body)).toEqual([]);
  });

  it('says why a password was refused, next to the field', async () => {
    await toSecondStep();
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { code: 'VALIDATION_FAILED', fields: [{ path: 'newPassword', code: 'BREACHED' }] },
        { status: 400 },
      ),
    );
    fill('123456', 'Nexus-Breached-Sample-2026');
    expect(await screen.findByText(/has appeared in a data breach/)).toBeTruthy();
    expect(screen.getByLabelText('New password').getAttribute('aria-invalid')).toBe('true');
    expect(done).not.toHaveBeenCalled();
  });

  it('a wrong code is shown on the code field', async () => {
    await toSecondStep();
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { code: 'VALIDATION_FAILED', fields: [{ path: 'smsCode', code: 'WRONG' }] },
        { status: 400 },
      ),
    );
    fill('000000', 'Copper-Kettle-Mountain-42');
    expect(await screen.findByText(/That code did not work/)).toBeTruthy();
  });

  it('the two passwords must match before anything is sent', async () => {
    await toSecondStep();
    fill('123456', 'Copper-Kettle-Mountain-42', 'Copper-Kettle-Mountain-43');
    expect(await screen.findByText('The two passwords are not the same.')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a used, replaced or expired link says so and offers a new one', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    render(<ResetPasswordForm onDone={done} />);
    fireEvent.click(screen.getByRole('button', { name: 'Text me a code' }));
    expect(await screen.findByText(/This link has expired or was already used/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Send me a new link' }).getAttribute('href')).toBe(
      '/forgot-password',
    );
  });

  it('without a token in the link it offers a new one straight away', async () => {
    window.location.hash = '';
    render(<ResetPasswordForm onDone={done} />);
    expect(await screen.findByText(/This link has expired or was already used/)).toBeTruthy();
  });
});
