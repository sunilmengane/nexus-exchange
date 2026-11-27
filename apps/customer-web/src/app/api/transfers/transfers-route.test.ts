// story: C7-07 · route handlers: Idempotency-Key required (rule 5), RFC 7807 errors (11 §4)
import { describe, expect, it } from 'vitest';
import { getCustomerApi } from '../../../lib/api/customer-api';
import { RECIPIENT_IDS } from '../../../lib/api/mock/fixtures';
import { POST as createTransfer } from './route';
import { POST as cancelTransfer } from './[id]/cancel/route';

async function freshQuoteId(): Promise<string> {
  const quote = await getCustomerApi().createIndicativeQuote({
    send: { minor: 30000n, currency: 'GBP' },
    to: 'NGN',
  });
  return quote.id;
}

function post(body: unknown, key?: string) {
  return new Request('http://test/api/transfers', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    body: JSON.stringify(body),
  });
}

const validBody = async () => ({
  indicativeQuoteId: await freshQuoteId(),
  recipientId: RECIPIENT_IDS.chinedu,
  purpose: 'EDUCATION',
  payInMethod: 'CARD',
});

describe('POST /api/transfers', () => {
  it('requires an Idempotency-Key', async () => {
    const res = await createTransfer(post(await validBody()));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
  });

  it('creates the transfer (201, wire format) and replays it for the same key', async () => {
    const body = await validBody();
    const first = await createTransfer(post(body, 'route-key-0000000001'));
    expect(first.status).toBe(201);
    const json = (await first.json()) as {
      id: string;
      send: { amountMinor: string };
      lockExpiresAt: string;
    };
    expect(json.send.amountMinor).toBe('30000');
    expect(typeof json.lockExpiresAt).toBe('string');
    const replay = await createTransfer(post(body, 'route-key-0000000001'));
    expect(((await replay.json()) as { id: string }).id).toBe(json.id);
  });

  it('returns 422 problems for invalid bodies and 409 for key reuse with a new body', async () => {
    const invalid = await createTransfer(post({ purpose: 'NOPE' }, 'route-key-0000000002'));
    expect(invalid.status).toBe(422);
    expect(invalid.headers.get('content-type')).toBe('application/problem+json');

    const body = await validBody();
    await createTransfer(post(body, 'route-key-0000000003'));
    const conflict = await createTransfer(
      post({ ...body, purpose: 'GIFT' }, 'route-key-0000000003'),
    );
    expect(conflict.status).toBe(409);
  });
});

describe('POST /api/transfers/{id}/cancel', () => {
  it('cancels a transfer waiting for payment, then answers 409', async () => {
    const created = await createTransfer(post(await validBody(), 'route-key-0000000004'));
    const { id } = (await created.json()) as { id: string };
    const params = Promise.resolve({ id });
    const ok = await cancelTransfer(new Request('http://test', { method: 'POST' }), { params });
    expect(ok.status).toBe(200);
    const again = await cancelTransfer(new Request('http://test', { method: 'POST' }), { params });
    expect(again.status).toBe(409);
  });
});
