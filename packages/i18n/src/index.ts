// UI text comes only from message keys (CLAUDE.md rule 14). Full ICU (plurals, select, number and
// date skeletons) and more locales come with P18-02; until then messages use {name} placeholders only.
import en from './messages/en.json';

export type MessageKey = keyof typeof en;
export type MessageValues = Readonly<Record<string, string>>;

const PLACEHOLDER = /\{(\w+)\}/g;

/**
 * Returns the message for `key` with {placeholders} filled from `values`. A placeholder without a
 * value throws, so a missing name can never render as "{name}" to a customer.
 */
export function t(key: MessageKey, values?: MessageValues): string {
  const message: string | undefined = en[key];
  // Keys are type-checked; this only fires if a bundle is out of date with the message file.
  if (message === undefined) throw new Error(`i18n: unknown message key "${key}"`);
  return message.replace(PLACEHOLDER, (_, name: string) => {
    const value = values?.[name];
    if (value === undefined) throw new Error(`i18n: message "${key}" needs a value for {${name}}`);
    return value;
  });
}

/** True when `key` exists, for keys built from data (e.g. status labels). */
export function hasMessage(key: string): key is MessageKey {
  return Object.hasOwn(en, key);
}
