// story: P4-05
import { describe, expect, it } from 'vitest';
import { isTransferReference, transferReference } from './reference';

describe('transferReference (P4-05)', () => {
  const day = new Date('2026-12-03T23:59:59Z');

  it('formats NX-{YYMMDD}-{6 Crockford base32} on the UTC day', () => {
    expect(transferReference(day, () => new Uint8Array([0, 0, 0, 0]))).toBe('NX-261203-000000');
    expect(transferReference(day, () => new Uint8Array([255, 255, 255, 255]))).toBe(
      'NX-261203-ZZZZZZ',
    );
    expect(transferReference(day, () => new Uint8Array([0x12, 0x34, 0x56, 0x78]))).toMatch(
      /^NX-261203-[0-9A-HJKMNP-TV-Z]{6}$/,
    );
  });

  it('never uses I, L, O or U, and recognises its own format', () => {
    // Every 5-bit digit value appears across these byte patterns.
    for (let i = 0; i < 256; i++) {
      const ref = transferReference(
        day,
        () => new Uint8Array([i, (i * 7) & 255, (i * 31) & 255, 255 - i]),
      );
      expect(isTransferReference(ref)).toBe(true);
      expect(ref.slice(10)).not.toMatch(/[ILOU]/);
    }
    expect(isTransferReference('NX-261203-ABCDEI')).toBe(false);
    expect(isTransferReference('NX-2612-ABCDEF')).toBe(false);
  });

  it('refuses too few random bytes', () => {
    expect(() => transferReference(day, () => new Uint8Array(3))).toThrow(RangeError);
  });
});
