// story: W1 hello slice · fetchApiHealth never throws and only trusts a real "ok".
import { describe, expect, it } from 'vitest';
import { fetchApiHealth } from './index';

const reply = (status: number, body: unknown) => async () =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('fetchApiHealth', () => {
  it('is ok only for a 200 with status ok', async () => {
    expect(await fetchApiHealth('http://api.test', reply(200, { status: 'ok' }))).toBe('ok');
    expect(await fetchApiHealth('http://api.test', reply(200, { status: 'fail' }))).toBe(
      'unreachable',
    );
    expect(await fetchApiHealth('http://api.test', reply(503, { status: 'ok' }))).toBe(
      'unreachable',
    );
  });

  it('calls /health on the base URL', async () => {
    let called = '';
    await fetchApiHealth('http://api.test:3002', async (input) => {
      called = String(input);
      return new Response('{"status":"ok"}');
    });
    expect(called).toBe('http://api.test:3002/health');
  });

  it('reports unreachable instead of throwing on network errors or bad JSON', async () => {
    const down = async (): Promise<Response> => {
      throw new TypeError('fetch failed');
    };
    expect(await fetchApiHealth('http://api.test', down)).toBe('unreachable');
    expect(await fetchApiHealth('http://api.test', async () => new Response('not json'))).toBe(
      'unreachable',
    );
  });
});
