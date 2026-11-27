// UI text comes only from message keys (CLAUDE.md rule 14). ICU formatting and more locales come with P18-02.
import en from './messages/en.json';

export type MessageKey = keyof typeof en;

export function t(key: MessageKey): string {
  return en[key];
}
