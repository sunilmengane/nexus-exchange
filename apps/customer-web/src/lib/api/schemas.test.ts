// story: P19-05 · 11 §1 wire format · CLAUDE.md rules 1 and 12
import { describe, expect, it } from 'vitest';
import { customerTransferSchema, moneySchema, quoteSchema } from './schemas';
import { moneyToWire, problem } from './wire';

describe('wire schemas (11 §1)', () => {
  it('turns string minor units into bigint and rejects decimals or unknown currencies', () => {
    expect(moneySchema.parse({ amountMinor: '30000', currency: 'GBP' })).toEqual({
      minor: 30000n,
      currency: 'GBP',
    });
    expect(() => moneySchema.parse({ amountMinor: '300.00', currency: 'GBP' })).toThrow();
    expect(() => moneySchema.parse({ amountMinor: 30000, currency: 'GBP' })).toThrow();
    expect(() => moneySchema.parse({ amountMinor: '1', currency: 'XYZ' })).toThrow();
  });

  it('a customer transfer cannot carry a raw status field through the schema', () => {
    const parsed = customerTransferSchema.safeParse({});
    expect(parsed.success).toBe(false);
    expect(Object.keys(customerTransferSchema.shape)).not.toContain('status');
  });
});

describe('wire helpers', () => {
  it('round-trips money through the wire format exactly', () => {
    const money = { minor: 900719925474099312n, currency: 'GBP' } as const;
    expect(moneySchema.parse(moneyToWire(money))).toEqual(money);
  });

  it('rejects quotes whose rate is not a decimal string (BR-MN-02)', () => {
    const shape = quoteSchema.shape.customerRate;
    expect(shape.safeParse('1937.12').success).toBe(true);
    expect(shape.safeParse(1937.12).success).toBe(false);
    expect(shape.safeParse('1,937.12').success).toBe(false);
  });

  it('builds RFC 7807 problems (11 §4)', async () => {
    const res = problem(422, 'INVALID_AMOUNT', 'Send amount must be positive');
    expect(res.status).toBe(422);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    expect(await res.json()).toMatchObject({ status: 422, code: 'INVALID_AMOUNT' });
  });
});
