// story: C2-01 review A4, R2 · OQ-158 · The API does not start on Vercel (production, staging,
// previews) without the website's shared secret, and never with one that is too short.
import { describe, expect, it } from 'vitest';
import { requiredBffSecret } from './startup-secrets';

const GOOD = 'b'.repeat(32);

describe('requiredBffSecret (OQ-158)', () => {
  it('on Vercel the secret is required, whatever the connector mode', () => {
    for (const VERCEL_ENV of ['production', 'preview']) {
      expect(() => requiredBffSecret({ VERCEL_ENV })).toThrow(/BFF_SHARED_SECRET/);
      expect(() => requiredBffSecret({ VERCEL_ENV, CONNECTOR_MODE: 'mock' })).toThrow(
        /BFF_SHARED_SECRET/,
      );
    }
    expect(requiredBffSecret({ VERCEL_ENV: 'preview', BFF_SHARED_SECRET: GOOD })).toBe(GOOD);
  });

  it('a secret that is set but short is refused everywhere', () => {
    const short = 'b'.repeat(31);
    expect(() => requiredBffSecret({ BFF_SHARED_SECRET: short })).toThrow(/32/);
    expect(() => requiredBffSecret({ BFF_SHARED_SECRET: short, CONNECTOR_MODE: 'mock' })).toThrow(
      /32/,
    );
  });

  it('off Vercel (local, CI) it is optional', () => {
    expect(requiredBffSecret({})).toBeUndefined();
    expect(requiredBffSecret({ BFF_SHARED_SECRET: GOOD })).toBe(GOOD);
  });
});
