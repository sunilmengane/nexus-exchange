import { describe, expect, it } from 'vitest';
import en from './messages/en.json';
import { t, type MessageKey } from './index';

describe('i18n', () => {
  it('returns a non-empty string for every key', () => {
    for (const key of Object.keys(en) as MessageKey[]) {
      expect(t(key).trim()).not.toBe('');
    }
  });
});
