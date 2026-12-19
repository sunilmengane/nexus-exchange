// story: C8-02
import { describe, expect, it } from 'vitest';
import { parseExpiry } from './card-client';

describe('parseExpiry', () => {
  it('reads MM/YY and MM/YYYY, refuses month 13', () => {
    expect(parseExpiry('12/30')).toEqual({ month: 12, year: 2030 });
    expect(parseExpiry(' 4 / 2031 ')).toEqual({ month: 4, year: 2031 });
    expect(parseExpiry('13/30')).toBeNull();
    expect(parseExpiry('1230')).toBeNull();
  });
});
