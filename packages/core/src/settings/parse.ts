// story: P21-01 · BR-ST-04 · CLAUDE.md rules 1, 10 · Turns a stored jsonb value into its typed value.
// The same rules as the database check platform.setting_value_ok, applied again on read: a value
// that is missing or does not fit its type, options or min/max falls back to the registry default
// and says why, so the caller can log and alert. Money stays bigint minor units (rule 1).
import { isCurrencyCode, type Money } from '../money';
import { SETTINGS, type SettingDef, type SettingKey, type SettingValue } from './registry';

export interface ParsedSetting<K extends SettingKey> {
  readonly value: SettingValue<K>;
  /** Set when the default was used instead of the stored value. Never contains the value itself. */
  readonly issue?: 'missing' | 'invalid';
}

const MINOR_UNITS = /^(0|[1-9][0-9]{0,17})$/;
const MAX_TEXT_LENGTH = 500;

function parseMoney(def: Extract<SettingDef, { type: 'money' }>, raw: unknown): Money | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const keys = Object.keys(raw).sort();
  if (keys.length !== 2 || keys[0] !== 'amount' || keys[1] !== 'currency') return null;
  const { amount, currency } = raw as { amount: unknown; currency: unknown };
  if (typeof amount !== 'string' || !MINOR_UNITS.test(amount)) return null;
  // A money setting keeps the currency it was defined in (also checked by the database).
  if (typeof currency !== 'string' || !isCurrencyCode(currency)) return null;
  if (currency !== def.default.currency) return null;
  const minor = BigInt(amount);
  if (def.min !== undefined && minor < def.min) return null;
  if (def.max !== undefined && minor > def.max) return null;
  return { minor, currency };
}

function parseValue(def: SettingDef, raw: unknown): unknown {
  switch (def.type) {
    case 'bool':
      return typeof raw === 'boolean' ? raw : null;
    case 'text':
      if (typeof raw !== 'string') return null;
      // Characters as Postgres length() counts them (code points, not UTF-16 units).
      return [...raw].length >= 1 && [...raw].length <= MAX_TEXT_LENGTH ? raw : null;
    case 'enum':
      return typeof raw === 'string' && def.options.includes(raw) ? raw : null;
    case 'money':
      return parseMoney(def, raw);
    default:
      if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) return null;
      if (def.min !== undefined && raw < def.min) return null;
      if (def.max !== undefined && raw > def.max) return null;
      if (def.options !== undefined && !def.options.includes(raw)) return null;
      return raw;
  }
}

/** The typed value of `key` from its stored jsonb (`undefined` when there is no row). */
export function parseSetting<K extends SettingKey>(key: K, raw: unknown): ParsedSetting<K> {
  const def: SettingDef = SETTINGS[key];
  if (raw === undefined || raw === null) {
    return { value: def.default as SettingValue<K>, issue: 'missing' };
  }
  const value = parseValue(def, raw);
  if (value === null) return { value: def.default as SettingValue<K>, issue: 'invalid' };
  return { value: value as SettingValue<K> };
}

/** The jsonb form of a typed value, as platform.setting stores it (money amount as a string). */
export function toStoredValue<K extends SettingKey>(key: K, value: SettingValue<K>): unknown {
  if (SETTINGS[key].type === 'money') {
    const { minor, currency } = value as Money;
    return { amount: minor.toString(), currency };
  }
  return value;
}

/** The registry default of `key`. */
export function settingDefault<K extends SettingKey>(key: K): SettingValue<K> {
  return SETTINGS[key].default as SettingValue<K>;
}
