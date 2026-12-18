// story: C8-02, C8-05, C8-06 · BR-PI-08, BR-PI-10
import { describe, expect, it } from 'vitest';
import { cardDeclineBlock, cardExpired, cardFundingAllowed } from './card-rules';

const at = (iso: string) => new Date(iso);

describe('BR-PI-08 debit only', () => {
  it('EC-PI-13 allows debit, refuses credit, charge and prepaid unless credit is switched on', () => {
    expect(cardFundingAllowed('DEBIT', false)).toBe(true);
    expect(cardFundingAllowed('CREDIT', false)).toBe(false);
    expect(cardFundingAllowed('CHARGE', false)).toBe(false);
    expect(cardFundingAllowed('PREPAID', false)).toBe(false);
    expect(cardFundingAllowed('CREDIT', true)).toBe(true);
    expect(cardFundingAllowed('CHARGE', true)).toBe(false);
  });
});

describe('card expiry', () => {
  it('is valid to the end of the expiry month', () => {
    expect(cardExpired(12, 2026, at('2026-12-31T23:59:59Z'))).toBe(false);
    expect(cardExpired(12, 2026, at('2027-01-01T00:00:00Z'))).toBe(true);
    expect(cardExpired(13, 2030, at('2026-12-06T00:00:00Z'))).toBe(true);
  });
});

describe('BR-PI-10 three declines in 24 h block the card for 24 h', () => {
  const now = at('2026-12-06T18:00:00Z');
  it('two declines do not block', () => {
    expect(
      cardDeclineBlock([at('2026-12-06T10:00:00Z'), at('2026-12-06T11:00:00Z')], now, 3),
    ).toEqual({ blocked: false });
  });
  it('the third decline blocks for 24 h from that decline', () => {
    const r = cardDeclineBlock(
      [at('2026-12-06T09:00:00Z'), at('2026-12-06T10:00:00Z'), at('2026-12-06T17:00:00Z')],
      now,
      3,
    );
    expect(r).toEqual({ blocked: true, retryAfter: at('2026-12-07T17:00:00Z') });
  });
  it('declines spread over more than 24 h do not block', () => {
    expect(
      cardDeclineBlock(
        [at('2026-12-05T09:00:00Z'), at('2026-12-05T20:00:00Z'), at('2026-12-06T10:00:00Z')],
        now,
        3,
      ),
    ).toEqual({ blocked: false });
  });
  it('the block ends 24 h after the third decline', () => {
    const d = [at('2026-12-04T09:00:00Z'), at('2026-12-04T10:00:00Z'), at('2026-12-04T11:00:00Z')];
    expect(cardDeclineBlock(d, now, 3)).toEqual({ blocked: false });
  });
  it('follows the setting', () => {
    expect(cardDeclineBlock([at('2026-12-06T17:00:00Z')], now, 1).blocked).toBe(true);
    expect(() => cardDeclineBlock([], now, 0)).toThrow();
  });
});
