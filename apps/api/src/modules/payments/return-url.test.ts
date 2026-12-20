// story: C7-09 · OQ-73 · BR-PI-05 · rule 11 · Where a card payment may send the customer back to.
import { AppError } from '@nexus/core';
import { describe, expect, it } from 'vitest';
import { assertReturnUrlAllowed } from './return-url';

const domains = ['app.brand.co.uk', 'brand.co.uk'];
const live = { domains, localDevelopment: false };

const refused = (url: string, policy = live) => {
  try {
    assertReturnUrlAllowed(url, policy);
  } catch (error) {
    return error instanceof AppError ? error.code : 'OTHER';
  }
  return 'ALLOWED';
};

describe('OQ-73 returnUrl outside the tenant verified domains is refused', () => {
  it('allows https on a verified domain, any path and port', () => {
    expect(refused('https://app.brand.co.uk/send/pay/card?x=1')).toBe('ALLOWED');
    expect(refused('https://APP.brand.co.uk:8443/done')).toBe('ALLOWED');
  });

  it('refuses another host, a look-alike and a parent or sub domain that is not verified', () => {
    expect(refused('https://evil.example/phish')).toBe('VALIDATION_FAILED');
    expect(refused('https://app.brand.co.uk.evil.example/')).toBe('VALIDATION_FAILED');
    expect(refused('https://evilbrand.co.uk/')).toBe('VALIDATION_FAILED');
    expect(refused('https://sub.app.brand.co.uk/')).toBe('VALIDATION_FAILED');
  });

  it('refuses plain http and other schemes for a real domain', () => {
    expect(refused('http://app.brand.co.uk/')).toBe('VALIDATION_FAILED');
    expect(refused('javascript:alert(1)')).toBe('VALIDATION_FAILED');
  });

  it('refuses a url with credentials and an address that is not a url', () => {
    expect(refused('https://app.brand.co.uk@evil.example/')).toBe('VALIDATION_FAILED');
    expect(refused('https://user:pw@app.brand.co.uk/')).toBe('VALIDATION_FAILED');
    expect(refused('not a url')).toBe('VALIDATION_FAILED');
  });

  it('a tenant with no verified domains has none to return to', () => {
    expect(refused('https://app.brand.co.uk/', { domains: [], localDevelopment: false })).toBe(
      'VALIDATION_FAILED',
    );
    expect(refused('http://localhost:3000/x', { domains: [], localDevelopment: false })).toBe(
      'VALIDATION_FAILED',
    );
  });

  it('local development: no verified domains, mock connectors and localhost only', () => {
    const local = { domains: [], localDevelopment: true };
    expect(refused('http://localhost:3000/send/pay/card', local)).toBe('ALLOWED');
    expect(refused('http://127.0.0.1:3000/x', local)).toBe('VALIDATION_FAILED');
    expect(refused('https://evil.example/', local)).toBe('VALIDATION_FAILED');
    // A tenant that has verified domains gets no local allowance, even in mock mode.
    expect(refused('http://localhost:3000/x', { domains, localDevelopment: true })).toBe(
      'VALIDATION_FAILED',
    );
  });

  it('http is allowed for a verified localhost domain only while the connectors are mock', () => {
    expect(
      refused('http://localhost:3000/x', { domains: ['localhost'], localDevelopment: true }),
    ).toBe('ALLOWED');
    expect(
      refused('http://localhost:3000/x', { domains: ['localhost'], localDevelopment: false }),
    ).toBe('VALIDATION_FAILED');
  });
});
