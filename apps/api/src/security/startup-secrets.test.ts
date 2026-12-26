// story: C2-01 review A4 · OQ-158 · The API does not start without the website's shared secret,
// except with mock connectors (local and tests).
import { describe, expect, it } from 'vitest';
import { requiredBffSecret } from './startup-secrets';

const GOOD = 'b'.repeat(32);

describe('requiredBffSecret (OQ-158)', () => {
  it('refuses to start without the secret, or with a short one, unless the connectors are mocks', () => {
    expect(() => requiredBffSecret({ CONNECTOR_MODE: 'live' })).toThrow(/BFF_SHARED_SECRET/);
    expect(() => requiredBffSecret({})).toThrow(/BFF_SHARED_SECRET/);
    expect(() =>
      requiredBffSecret({ CONNECTOR_MODE: 'live', BFF_SHARED_SECRET: 'b'.repeat(31) }),
    ).toThrow(/32/);
  });

  it('gives the secret when it is long enough', () => {
    expect(requiredBffSecret({ CONNECTOR_MODE: 'live', BFF_SHARED_SECRET: GOOD })).toBe(GOOD);
  });

  it('with mock connectors the secret is optional', () => {
    expect(requiredBffSecret({ CONNECTOR_MODE: 'mock' })).toBeUndefined();
    expect(requiredBffSecret({ CONNECTOR_MODE: 'mock', BFF_SHARED_SECRET: 'short' })).toBe('short');
  });
});
