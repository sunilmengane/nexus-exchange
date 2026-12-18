// story: P1-03 · OQ-72 · The website's step-up routes: the code check validates its input, and the
// payment and recipient routes pass the step-up token on to the API unchanged.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const callApi = vi.fn();
vi.mock('../../../lib/api/recipients-source', () => ({
  callApi: (...args: unknown[]) => callApi(...args),
}));

import { POST as pay } from '../transfers/[id]/payment/route';
import { POST as addRecipient } from '../recipients/route';
import { POST as verify } from './[id]/verify/route';

const ID = '6b1f6f2e-1c1d-4c55-9a43-0f6a2b1f1c01';
const ok = () => new Response(JSON.stringify({ token: 't' }), { status: 200 });

beforeEach(() => {
  callApi.mockReset();
  callApi.mockImplementation(async () => ok());
});

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://test${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

describe('POST /api/step-up/{id}/verify', () => {
  it('sends only a 6-digit code for a real challenge id to the API', async () => {
    const res = await verify(post('/x', { code: '123456' }), {
      params: Promise.resolve({ id: ID }),
    });
    expect(res.status).toBe(200);
    expect(callApi).toHaveBeenCalledWith(`/v1/me/step-up/${ID}/verify`, {
      method: 'POST',
      body: { code: '123456' },
    });
  });

  it('refuses a bad code or id before calling the API', async () => {
    for (const [id, code] of [
      [ID, '12345'],
      [ID, 'abcdef'],
      ['not-a-uuid', '123456'],
    ] as const) {
      const res = await verify(post('/x', { code }), { params: Promise.resolve({ id }) });
      expect(res.status).toBe(400);
    }
    expect(callApi).not.toHaveBeenCalled();
  });
});

describe('the step-up token is passed on', () => {
  it('on the payment', async () => {
    await pay(
      post(
        '/x',
        { method: 'CARD' },
        { 'idempotency-key': 'k'.repeat(16), 'x-step-up-token': 'tok' },
      ),
      {
        params: Promise.resolve({ id: ID }),
      },
    );
    expect(callApi).toHaveBeenCalledWith(
      `/v1/customer/transfers/${ID}/payment`,
      expect.objectContaining({ stepUpToken: 'tok', idempotencyKey: 'k'.repeat(16) }),
    );
  });

  it('on a new recipient', async () => {
    await addRecipient(
      post(
        '/x',
        {
          bankCode: '058',
          accountNumber: '0123456785',
          firstName: 'A',
          lastName: 'B',
          relationship: 'FAMILY',
          confirmPartialMatch: false,
        },
        { 'idempotency-key': 'k'.repeat(16), 'x-step-up-token': 'tok' },
      ),
    );
    expect(callApi).toHaveBeenCalledWith(
      '/v1/customer/recipients',
      expect.objectContaining({ stepUpToken: 'tok' }),
    );
  });

  it('and is left out when there is none', async () => {
    await pay(post('/x', { method: 'CARD' }, { 'idempotency-key': 'k'.repeat(16) }), {
      params: Promise.resolve({ id: ID }),
    });
    const init = callApi.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(init).not.toHaveProperty('stepUpToken');
  });
});
