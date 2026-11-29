// story: P1-05 · safeNext keeps sign-in from being an open redirect.
import { describe, expect, it } from 'vitest';
import { safeNext } from './config';

describe('safeNext', () => {
  it('keeps same-site paths with their query', () => {
    expect(safeNext('/t/nexus/customers?filter=BUSINESS')).toBe(
      '/t/nexus/customers?filter=BUSINESS',
    );
  });

  it('refuses anything that could leave the site', () => {
    for (const bad of [
      'https://evil.test',
      '//evil.test/x',
      '/\\evil.test',
      'evil.test',
      '',
      null,
      undefined,
    ]) {
      expect(safeNext(bad)).toBe('/');
    }
  });

  it('never sends a signed-in person back to the sign-in or sign-out pages', () => {
    expect(safeNext('/login/two-step')).toBe('/');
    expect(safeNext('/logout')).toBe('/');
  });
});
