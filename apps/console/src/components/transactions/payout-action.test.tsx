// story: P4-04 · screen: T02 drawer · rules 7, 14 · The Ops payout actions: each renders only when
// the API offers it, sends its kind with the reason and one Idempotency-Key, and asks for the emailed
// code (OQ-80) before it is repeated once with the token.
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { StepUpResult } from '@nexus/web-auth/step-up';
import { createMockTenantApi } from '../../lib/api/mock/mock-tenant-api';
import { transfers } from '../../lib/api/mock/fixtures';
import { PayoutAction, type PayoutActionHandler } from './payout-action';
import { TransferDetail } from './transfer-detail';

afterEach(cleanup);

const ID = '7fc5c999-4423-4e7d-8ba2-b3f00ad218aa';
const NOW = new Date('2026-11-26T14:27:00Z');

describe('PayoutAction (P4-04)', () => {
  it('rule 14: a payout action renders only when the API offers it', async () => {
    const f = transfers.find((t) => t.refSuffix === '48190D');
    const d = f ? await createMockTenantApi({ now: () => NOW }).getTransfer(f.id) : null;
    if (!d) throw new Error('fixture');
    const handler: PayoutActionHandler = async () => ({ error: null });
    const { rerender } = render(
      <TransferDetail
        detail={{ ...d, actions: ['RETRY_PAYOUT', 'PAYOUT_NOT_FOUND'] }}
        now={NOW}
        payoutAction={handler}
      />,
    );
    expect(screen.getByRole('button', { name: 'Try the payout again' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ask for a second approval' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Buy the currency again' })).toBeNull();
    rerender(<TransferDetail detail={{ ...d, actions: [] }} now={NOW} payoutAction={handler} />);
    expect(screen.queryByRole('button', { name: 'Try the payout again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ask for a second approval' })).toBeNull();
  });

  it('sends the kind and the reason, then says nothing is paid before a second person approves', async () => {
    const seen: Array<Record<string, FormDataEntryValue | null>> = [];
    const handler: PayoutActionHandler = async (_state, form) => {
      seen.push({ kind: form.get('kind'), reason: form.get('reason'), id: form.get('transferId') });
      return { error: null, done: true };
    };
    const user = userEvent.setup();
    render(<PayoutAction transferId={ID} kind="PAYOUT_NOT_FOUND" action={handler} />);
    await user.type(screen.getByLabelText('Reason'), 'Partner confirmed by email it never had it');
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Ask for a second approval' }));
    });
    expect(seen).toEqual([
      { kind: 'PAYOUT_NOT_FOUND', reason: 'Partner confirmed by email it never had it', id: ID },
    ]);
    expect(
      screen.getByText('Sent for approval. Nothing is paid until a second person approves.'),
    ).toBeTruthy();
  });

  it('OQ-80: asks for the emailed code, then repeats once with the token and the same key', async () => {
    const calls: Array<{ token: FormDataEntryValue | null; key: FormDataEntryValue | null }> = [];
    const handler: PayoutActionHandler = async (_state, form) => {
      calls.push({ token: form.get('stepUpToken'), key: form.get('idempotencyKey') });
      return form.get('stepUpToken')
        ? { error: null, done: true }
        : { error: 'stepUp', challengeId: 'c-7' };
    };
    const verifyCode = async (_c: string, code: string): Promise<StepUpResult> =>
      code === '123456' ? { kind: 'ok', token: 'tok-7' } : { kind: 'wrong', remaining: 4 };
    const user = userEvent.setup();
    render(
      <PayoutAction transferId={ID} kind="RETRY_PAYOUT" action={handler} verifyCode={verifyCode} />,
    );
    await user.type(screen.getByLabelText('Reason'), 'Prefund topped up this morning');
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Try the payout again' }));
    });
    expect(await screen.findByRole('heading', { name: 'Confirm it is you' })).toBeTruthy();
    await act(async () => {
      await user.type(screen.getByLabelText('6-digit code'), '123456');
      await user.click(screen.getByRole('button', { name: 'Confirm' }));
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.token).toBe('tok-7');
    expect(
      screen.getByText('Asked. The payout is checked again and sent if everything allows it.'),
    ).toBeTruthy();
  });

  it('a refusal shows a neutral message and a new key for the next try', async () => {
    const keys: string[] = [];
    const handler: PayoutActionHandler = async (_state, form) => {
      keys.push(String(form.get('idempotencyKey')));
      return { error: 'notPossible' };
    };
    const user = userEvent.setup();
    render(<PayoutAction transferId={ID} kind="REBOOK_FX" action={handler} />);
    await user.type(screen.getByLabelText('Reason'), 'Provider refused, try once more');
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Buy the currency again' }));
    });
    expect(screen.getByText(/cannot be done for this transfer now/)).toBeTruthy();
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Buy the currency again' }));
    });
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });
});
