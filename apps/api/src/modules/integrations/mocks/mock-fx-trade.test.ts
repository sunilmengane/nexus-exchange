// story: P4-01 · 12 §2 (FxTradePort) · rules 5, 9
import { describe, expect, it } from 'vitest';
import { fxTradePort } from '../fx-trade';
import { MockInProductionError } from '../messaging';
import { mockFxTrade } from './mock-fx-trade';

const request = {
  clientRef: 'FX-1',
  sell: { minor: 49_548n, currency: 'GBP' },
  buy: { minor: 98_800_000n, currency: 'NGN' },
} as const;

describe('mock FX trade', () => {
  it('books GBP/NGN at Rx 1995 and remembers it by clientRef', async () => {
    const port = mockFxTrade();
    expect(await port.get('FX-1')).toBeNull();
    const first = await port.book(request);
    expect(first).toMatchObject({ status: 'BOOKED', rate: '1995' });
    expect(await port.book(request)).toEqual(first);
    expect(await port.get('FX-1')).toEqual(first);
  });

  it('fails a pair it does not trade', async () => {
    const result = await mockFxTrade().book({
      ...request,
      sell: { minor: 1n, currency: 'USD' },
    });
    expect(result.status).toBe('FAILED');
  });

  it('is only used with CONNECTOR_MODE=mock, never in production', () => {
    expect(() => fxTradePort(undefined)).toThrow(/CONNECTOR_MODE/);
    expect(() => fxTradePort('mock', 'production')).toThrow(MockInProductionError);
    expect(fxTradePort('mock', 'preview').provider).toBe('mock-fx');
  });
});
