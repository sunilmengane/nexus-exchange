// story: C2-01, C2-02 · screen: M02 · BR-SE-02 · OQ-150 · The create-account form: terms box unticked
// and required, marketing consent a separate unticked box, and the password checklist says why a
// password was refused.
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { a11yProblems } from '../../lib/test/a11y';
import { SignupForm, type SignupAction } from './signup-form';

afterEach(cleanup);

const legal = {
  termsId: 't-1',
  privacyId: 'p-1',
  termsBody: 'Terms text',
  privacyBody: 'Privacy text',
};
const show = (action: SignupAction = vi.fn(async () => ({})), passwordMinLength = 12) =>
  render(
    <SignupForm
      action={action}
      sendingCountries={['GB', 'IE']}
      legal={legal}
      passwordMinLength={passwordMinLength}
    />,
  );

async function fillAndSubmit(password = 'correct-horse-12') {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Email'), 'ada@mail.test');
  await user.type(screen.getByLabelText('Mobile number'), '07700 900123');
  await user.type(screen.getByLabelText('Create a password'), password);
  await user.click(screen.getByRole('checkbox', { name: /I accept the Terms/ }));
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  return user;
}

describe('SignupForm (M02)', () => {
  it('C2-01 the T&Cs box is unticked and required', () => {
    show();
    const terms = screen.getByRole('checkbox', { name: /I accept the Terms/ });
    expect((terms as HTMLInputElement).checked).toBe(false);
    expect((terms as HTMLInputElement).required).toBe(true);
  });

  it('C2-01 marketing consent is a separate unticked box', () => {
    show();
    const marketing = screen.getByRole('checkbox', { name: /offers and rate alerts/ });
    expect((marketing as HTMLInputElement).checked).toBe(false);
    expect((marketing as HTMLInputElement).required).toBe(false);
    expect(marketing).not.toBe(screen.getByRole('checkbox', { name: /I accept the Terms/ }));
  });

  it('BR-SE-02 the password meter shows why a password is refused', async () => {
    const action = vi.fn<SignupAction>(async () => ({ fields: { password: 'BREACHED' } }));
    show(action);
    const user = userEvent.setup();
    const length = screen.getByText('At least 12 characters').closest('li');
    await user.type(screen.getByLabelText('Create a password'), 'short');
    expect(length?.getAttribute('data-state')).toBe('unmet');
    await user.type(screen.getByLabelText('Create a password'), '-but-now-long');
    expect(length?.getAttribute('data-state')).toBe('met');

    await user.type(screen.getByLabelText('Email'), 'ada@mail.test');
    await user.type(screen.getByLabelText('Mobile number'), '07700 900123');
    await user.click(screen.getByRole('checkbox', { name: /I accept the Terms/ }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByText(/appeared in a data breach/)).toBeTruthy();
    const breached = screen.getByText('Not a common or leaked password').closest('li');
    expect(breached?.getAttribute('data-state')).toBe('failed');
    const sent = action.mock.calls[0]?.[1];
    expect(sent?.get('acceptedLegalIds')).toBe('t-1,p-1');
    expect(sent?.get('marketingConsent')).toBeNull();
    expect(sent?.get('type')).toBe('INDIVIDUAL');
  });

  it('offers only the sending countries and passes the structural accessibility check', () => {
    const { container } = show();
    const options = [...screen.getByLabelText('Country you live in').querySelectorAll('option')];
    expect(options.map((o) => o.value)).toEqual(['GB', 'IE']);
    expect(a11yProblems(container)).toEqual([]);
  });

  it('BR-SE-02 a password too easy to guess says so against its line, linked to the field', async () => {
    show(vi.fn<SignupAction>(async () => ({ fields: { password: 'TOO_WEAK' } })));
    await fillAndSubmit();
    const message = await screen.findByText(/too easy to guess/);
    const strength = screen.getByText('Hard to guess').closest('li');
    expect(strength?.getAttribute('data-state')).toBe('failed');
    const field = screen.getByLabelText('Create a password');
    expect(field.getAttribute('aria-describedby')?.split(' ')).toContain(message.id);
    // The first refused field gets the focus.
    expect(document.activeElement).toBe(field);
  });

  it('the minimum length comes from the API and counts characters, not UTF-16 units', async () => {
    show(undefined, 14);
    const user = userEvent.setup();
    const length = screen.getByText('At least 14 characters').closest('li');
    // 13 characters that are 26 UTF-16 units: not long enough.
    await user.type(screen.getByLabelText('Create a password'), '🙂'.repeat(13));
    expect(length?.getAttribute('data-state')).toBe('unmet');
    await user.type(screen.getByLabelText('Create a password'), '🙂');
    expect(length?.getAttribute('data-state')).toBe('met');
  });

  it('C2-01 new Terms in force: the form shows them and accepts their ids next time', async () => {
    const action = vi
      .fn<SignupAction>()
      .mockResolvedValueOnce({
        fields: { acceptedLegalIds: 'MUST_ACCEPT_CURRENT' },
        legal: {
          termsId: 't-2',
          privacyId: 'p-2',
          termsBody: 'New terms',
          privacyBody: 'New privacy',
        },
      })
      .mockResolvedValueOnce({});
    show(action);
    const user = await fillAndSubmit();
    expect(await screen.findByText('New terms')).toBeTruthy();
    await user.click(screen.getByRole('checkbox', { name: /I accept the Terms/ }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await vi.waitFor(() => expect(action).toHaveBeenCalledTimes(2));
    expect(action.mock.calls[1]?.[1].get('acceptedLegalIds')).toBe('t-2,p-2');
  });
});
