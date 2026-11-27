// story: C6-01 · screen: W03 · C7-05 (send only to verified) · rule 12
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createMockCustomerApi } from '../../lib/api/mock/mock-customer-api';
import { RECIPIENT_IDS } from '../../lib/api/mock/fixtures';
import type { Recipient } from '../../lib/api/schemas';
import { RecipientList, matchesRecipient } from './recipient-list';

let recipients: Recipient[] = [];

beforeAll(async () => {
  recipients = await createMockCustomerApi().listRecipients();
});

afterEach(cleanup);

function rows() {
  return screen.getAllByRole('row').slice(1); // skip the header row
}

function rowAt(index: number): HTMLElement {
  const row = rows()[index];
  if (!row) throw new Error(`no row at ${index}`);
  return row;
}

function rowWith(text: string): HTMLElement {
  const row = rows().find((r) => r.textContent?.includes(text));
  if (!row) throw new Error(`no row containing ${text}`);
  return row;
}

function recipientNamed(name: string): Recipient {
  const recipient = recipients.find((r) => r.name === name);
  if (!recipient) throw new Error(`no recipient ${name}`);
  return recipient;
}

describe('RecipientList (W03)', () => {
  it('lists every saved recipient with bank, masked account and relationship', () => {
    render(<RecipientList recipients={recipients} />);
    expect(rows()).toHaveLength(5);
    const ngozi = rowAt(0);
    expect(within(ngozi).getByText('Ngozi Adeyemi')).toBeTruthy();
    expect(within(ngozi).getByText('Access Bank')).toBeTruthy();
    expect(ngozi.textContent).toContain('3456');
    expect(ngozi.textContent).not.toMatch(/\d{5,}/); // never more than the last 4 digits
    expect(within(ngozi).getByText('Family')).toBeTruthy();
  });

  it('C7-05: Send only for payable recipients; others show their status instead', () => {
    render(<RecipientList recipients={recipients} />);
    const send = screen.getByRole('link', { name: 'Send money to Ngozi Adeyemi' });
    expect(send.getAttribute('href')).toBe(`/send?to=${RECIPIENT_IDS.ngozi}`);
    expect(screen.queryByRole('link', { name: 'Send money to Amaka Eze' })).toBeNull();
    const amaka = rowWith('Amaka Eze');
    expect(within(amaka).getByText('Being checked')).toBeTruthy();
  });

  it('searches by name, bank or last digits, and says how many match', async () => {
    render(<RecipientList recipients={recipients} />);
    const search = screen.getByLabelText('Search by name, bank or last digits');
    await userEvent.type(search, 'gtbank');
    expect(rows()).toHaveLength(1);
    expect(screen.getByRole('status').textContent).toBe('Showing 1 of 5 recipients');
    await userEvent.clear(search);
    await userEvent.type(search, '2207');
    expect(within(rowAt(0)).getByText('Kunle Bello')).toBeTruthy();
  });

  it('explains when nothing matches', async () => {
    render(<RecipientList recipients={recipients} />);
    await userEvent.type(screen.getByLabelText('Search by name, bank or last digits'), 'zzz');
    expect(screen.getByText('No recipients match "zzz"')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('shows an empty state when there are no recipients at all', () => {
    render(<RecipientList recipients={[]} />);
    expect(screen.getByText('No recipients yet')).toBeTruthy();
  });

  it('matches digits only against the account, never a name', () => {
    const ngozi = recipientNamed('Ngozi Adeyemi');
    expect(matchesRecipient(ngozi, '345')).toBe(true);
    expect(matchesRecipient(ngozi, '999')).toBe(false);
    expect(matchesRecipient(ngozi, '  NGOZI ')).toBe(true);
  });
});
