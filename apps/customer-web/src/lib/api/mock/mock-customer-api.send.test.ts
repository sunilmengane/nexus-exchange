// story: C7-07 · rules 5 (idempotency), 8 (lock, immutable quotes) · BR-TR-02 · BR-QT-01
import { describe, expect, it } from 'vitest';
import { ApiError } from '../customer-api-contract';
import type { CreateTransferRequest } from '../schemas';
import { createMockCustomerApi } from './mock-customer-api';
import { RECIPIENT_IDS } from './fixtures';

const T0 = new Date('2026-11-26T14:27:00Z');

async function setup() {
  let clock = T0;
  const api = createMockCustomerApi({ now: () => clock });
  const quote = await api.createIndicativeQuote({
    send: { minor: 30000n, currency: 'GBP' },
    to: 'NGN',
  });
  const request: CreateTransferRequest = {
    indicativeQuoteId: quote.id,
    recipientId: RECIPIENT_IDS.ngozi,
    purpose: 'FAMILY_SUPPORT',
    payInMethod: 'OPEN_BANKING',
  };
  return { api, quote, request, advance: (ms: number) => (clock = new Date(clock.getTime() + ms)) };
}

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected an ApiError');
}

describe('createTransfer (C7-07)', () => {
  it('locks a NEW quote snapshot for 15 minutes and waits for payment', async () => {
    const { api, quote, request } = await setup();
    const transfer = await api.createTransfer(request, 'key-0000000000000001');
    expect(transfer.quote.type).toBe('LOCKED');
    expect(transfer.quote.id).not.toBe(quote.id); // quotes are immutable snapshots
    expect(transfer.quote.receive).toEqual(quote.receive);
    expect(new Date(transfer.lockExpiresAt).getTime() - T0.getTime()).toBe(15 * 60_000);
    expect(transfer.customerStatus.label).toBe('waitingForPayment');
    expect(transfer.actions).toEqual(['PAY', 'CANCEL']);
    expect(transfer.ref).toMatch(/^NX-261126-[A-Z0-9]{6}$/);
  });

  it('shows up first in the activity list', async () => {
    const { api, request } = await setup();
    const transfer = await api.createTransfer(request, 'key-0000000000000002');
    expect((await api.listTransfers({ limit: 1 })).data[0]?.id).toBe(transfer.id);
  });

  it('rule 5: replaying the same key and body returns the same transfer, once', async () => {
    const { api, request } = await setup();
    const first = await api.createTransfer(request, 'key-0000000000000003');
    const again = await api.createTransfer({ ...request }, 'key-0000000000000003');
    expect(again.id).toBe(first.id);
    const all = await api.listTransfers({ limit: 200 });
    expect(all.data.filter((t) => t.id === first.id)).toHaveLength(1);
  });

  it('rule 5: the same key with a different body is a conflict', async () => {
    const { api, request } = await setup();
    await api.createTransfer(request, 'key-0000000000000004');
    const error = await rejection(
      api.createTransfer({ ...request, purpose: 'GIFT' }, 'key-0000000000000004'),
    );
    expect(error).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT', status: 409 });
  });

  it('refuses an expired indicative quote (BR-QT-01: get a new one)', async () => {
    const { api, request, advance } = await setup();
    advance(15 * 60_000);
    expect(await rejection(api.createTransfer(request, 'key-0000000000000005'))).toMatchObject({
      code: 'QUOTE_EXPIRED',
    });
  });

  it('BR-TR-02: "Other" needs a description', async () => {
    const { api, request } = await setup();
    const error = await rejection(
      api.createTransfer({ ...request, purpose: 'OTHER' }, 'key-0000000000000006'),
    );
    expect(error.code).toBe('VALIDATION');
    const ok = await api.createTransfer(
      { ...request, purpose: 'OTHER', purposeDetail: 'School uniform' },
      'key-0000000000000007',
    );
    expect(ok.customerStatus.label).toBe('waitingForPayment');
  });

  it('refuses unknown quotes and recipients', async () => {
    const { api, request } = await setup();
    expect(
      (
        await rejection(
          api.createTransfer(
            { ...request, indicativeQuoteId: crypto.randomUUID() },
            'key-0000000000000008',
          ),
        )
      ).code,
    ).toBe('NOT_FOUND');
    expect(
      (
        await rejection(
          api.createTransfer(
            { ...request, recipientId: crypto.randomUUID() },
            'key-0000000000000009',
          ),
        )
      ).code,
    ).toBe('NOT_FOUND');
  });

  it('refuses an amount over the remaining monthly allowance', async () => {
    const { api, request } = await setup();
    const big = await api.createIndicativeQuote({
      send: { minor: 470001n, currency: 'GBP' },
      to: 'NGN',
    });
    const error = await rejection(
      api.createTransfer({ ...request, indicativeQuoteId: big.id }, 'key-0000000000000010'),
    );
    expect(error).toMatchObject({ code: 'LIMIT_EXCEEDED', status: 422 });
  });
});

describe('cancelTransfer', () => {
  it('cancels while CANCEL is offered, then refuses', async () => {
    const { api, request } = await setup();
    const transfer = await api.createTransfer(request, 'key-0000000000000011');
    const cancelled = await api.cancelTransfer(transfer.id);
    expect(cancelled.customerStatus.label).toBe('cancelled');
    expect(cancelled.actions).toEqual([]);
    expect((await rejection(api.cancelTransfer(transfer.id))).code).toBe('ACTION_NOT_ALLOWED');
  });
});

describe('public config', () => {
  it('lists the GB -> NG corridor with every BR-TR-02 purpose and the disclosure', async () => {
    const { api } = await setup();
    const [corridor] = await api.listCorridors();
    expect(corridor?.purposes).toContain('FAMILY_SUPPORT');
    expect(corridor?.payInMethods).toEqual(['OPEN_BANKING', 'CARD', 'WALLET']);
    expect((await api.getTenantConfig()).principalDisclosure).toContain('[PLACEHOLDER');
  });
});

describe('recipients (C6-01, C7-05)', () => {
  it('serialises customer statuses only and refuses to pay a recipient still being checked', async () => {
    const { api, request } = await setup();
    const list = await api.listRecipients();
    expect(JSON.stringify(list)).not.toContain('PENDING_VERIFICATION');
    const amaka = list.find((r) => r.id === RECIPIENT_IDS.amaka);
    expect(amaka?.customerStatus).toEqual({
      label: 'beingChecked',
      tone: 'warning',
      canSend: false,
    });
    expect(list.filter((r) => r.customerStatus.canSend)).toHaveLength(4);
    const error = await rejection(
      api.createTransfer({ ...request, recipientId: RECIPIENT_IDS.amaka }, 'key-0000000000000012'),
    );
    expect(error).toMatchObject({ code: 'RECIPIENT_NOT_READY', status: 422 });
  });
});
