// story: C11-01 · W04 URL parameters are validated, never passed through blindly
import { describe, expect, it } from 'vitest';
import { activityHref, parseActivityParams } from './params';

describe('parseActivityParams', () => {
  it('accepts known filters, trims and caps the search, and checks the cursor shape', () => {
    expect(
      parseActivityParams({
        filter: 'NEEDS_YOU',
        q: '  ngozi ',
        cursor: 'a1000000-0000-4000-8000-000000000003',
      }),
    ).toEqual({ filter: 'NEEDS_YOU', q: 'ngozi', cursor: 'a1000000-0000-4000-8000-000000000003' });
    expect(parseActivityParams({ q: 'x'.repeat(100) }).q).toHaveLength(60);
  });

  it('falls back to safe defaults for anything unexpected', () => {
    expect(parseActivityParams({ filter: 'DROP TABLE', cursor: '../../etc' })).toEqual({
      filter: 'ALL',
      q: '',
      cursor: null,
    });
    expect(parseActivityParams({ filter: ['DONE', 'ALL'] }).filter).toBe('DONE');
  });
});

describe('activityHref', () => {
  it('keeps only non-default values', () => {
    expect(activityHref({ filter: 'ALL', q: '' })).toBe('/transfers');
    expect(activityHref({ filter: 'DONE', q: '300' })).toBe('/transfers?filter=DONE&q=300');
    expect(activityHref({ q: 'a&b' })).toBe('/transfers?q=a%26b');
  });
});
