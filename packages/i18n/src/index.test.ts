import { describe, expect, it } from 'vitest';
import {
  RECIPIENT_STATUSES,
  TRANSFER_STATUSES,
  customerRecipientView,
  customerStatusView,
} from '@nexus/core';
import en from './messages/en.json';
import { hasMessage, t, type MessageKey } from './index';

describe('i18n', () => {
  it('has a non-empty message for every key', () => {
    for (const key of Object.keys(en) as MessageKey[]) {
      expect((en as Record<string, string>)[key]?.trim(), key).not.toBe('');
    }
  });

  it('fills placeholders', () => {
    expect(t('common.greeting.afternoon', { name: 'Tunde' })).toBe('Good afternoon, Tunde');
  });

  it('names the key when a bundle is out of date with the messages', () => {
    expect(() => t('no.such.key' as MessageKey)).toThrow('i18n: unknown message key "no.such.key"');
  });

  it('throws instead of showing a raw placeholder to a customer', () => {
    expect(() => t('common.greeting.afternoon')).toThrow(/needs a value for \{name\}/);
  });

  it('has a customer label for every transfer status (07 §1.1)', () => {
    for (const status of TRANSFER_STATUSES) {
      const key = `transfer.status.${customerStatusView(status).label}`;
      expect(hasMessage(key), key).toBe(true);
    }
  });

  it('has a customer label for every recipient status (07 §7)', () => {
    for (const status of RECIPIENT_STATUSES) {
      const key = `recipient.status.${customerRecipientView(status).label}`;
      expect(hasMessage(key), key).toBe(true);
    }
  });
});
