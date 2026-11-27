// story: P19-02 · 11 §4 · rule 12
import { describe, expect, it } from 'vitest';
import { AppError, ERRORS, ERROR_CODES, isErrorCode } from './errors';

describe('error catalogue (11 §4)', () => {
  it('has every code 11 §4 lists, plus INTERNAL_ERROR', () => {
    for (const code of [
      'VALIDATION_FAILED',
      'UNAUTHENTICATED',
      'FORBIDDEN',
      'NOT_FOUND',
      'CONFLICT_VERSION',
      'IDEMPOTENCY_KEY_REUSED',
      'RATE_LIMITED',
      'STEP_UP_REQUIRED',
      'CUSTOMER_FROZEN',
      'LIMIT_EXCEEDED',
      'INVALID_STATE_TRANSITION',
      'PROVIDER_UNAVAILABLE',
      'INTERNAL_ERROR',
    ]) {
      expect(isErrorCode(code)).toBe(true);
    }
    expect(isErrorCode('SOMETHING_ELSE')).toBe(false);
  });

  it('maps each code to an HTTP error status (412 for If-Match, 429 for rate limits)', () => {
    for (const code of ERROR_CODES) {
      expect(ERRORS[code].status).toBeGreaterThanOrEqual(400);
      expect(ERRORS[code].status).toBeLessThan(600);
    }
    expect(ERRORS.CONFLICT_VERSION.status).toBe(412);
    expect(ERRORS.RATE_LIMITED.status).toBe(429);
  });

  it('rule 12: no title hints at a compliance reason', () => {
    for (const code of ERROR_CODES) {
      expect(ERRORS[code].title).not.toMatch(
        /compliance|sanction|aml|sar\b|fraud|suspicious|frozen/i,
      );
    }
    expect(ERRORS.CUSTOMER_FROZEN.title).toBe('Account needs attention');
  });
});

describe('AppError', () => {
  it('carries code, status, detail, fields and extras', () => {
    const e = new AppError('LIMIT_EXCEEDED', {
      detail: 'Over the 30-day limit',
      fields: [{ path: 'amount', code: 'TOO_BIG' }],
      extra: { limitWindow: 'ROLLING_30_DAYS' },
    });
    expect(e).toBeInstanceOf(Error);
    expect(e).toMatchObject({
      name: 'AppError',
      code: 'LIMIT_EXCEEDED',
      status: 422,
      detail: 'Over the 30-day limit',
      fields: [{ path: 'amount', code: 'TOO_BIG' }],
      extra: { limitWindow: 'ROLLING_30_DAYS' },
    });
  });

  it('defaults its message to the title and leaves optional parts unset', () => {
    const e = new AppError('NOT_FOUND');
    expect(e.message).toBe('Not found');
    expect(e.detail).toBeUndefined();
    expect(e.fields).toBeUndefined();
  });
});
