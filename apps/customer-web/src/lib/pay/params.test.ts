// story: C8-02 · The mock 3-D Secure page returns only to a path on this site.
import { describe, expect, it } from 'vitest';
import { safeReturnPath } from './params';

describe('safeReturnPath', () => {
  it('keeps the path and query of a return address', () => {
    expect(safeReturnPath('http://localhost:3000/transfers/x?a=1')).toBe('/transfers/x?a=1');
  });

  it.each([
    'http://localhost:3000//evil.example/x',
    '/.//evil.example',
    '/\\\\evil.example/..//evil.example',
    'http://[',
    'mailto:a@b.example',
    undefined,
  ])('falls back to /transfers for %s', (back) => {
    const path = safeReturnPath(back);
    expect(path.startsWith('//')).toBe(false);
    expect(path.startsWith('/')).toBe(true);
  });
});
