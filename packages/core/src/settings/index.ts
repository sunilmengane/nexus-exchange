// story: P21-01 · 25 §2 · rule 10 ("settings over code") · The platform settings the code may read,
// each with its value type, and the strict decoder from the stored JSON (platform.setting.value) to
// typed values. Values themselves live only in the database (seeded from 25); an integration test
// checks this list against the registry, so a key or type can never drift.
import { isCurrencyCode, type Money } from '../money';

export type SettingType =
  'bool' | 'text' | 'enum' | 'money' | 'int' | 'minutes' | 'bps' | 'percent' | 'years';

export const SETTING_TYPES = {
  'platform.maint': 'bool',
  'platform.maintmsg': 'text',
  'platform.signup': 'bool',
  'platform.demo': 'bool',
  'platform.tro': 'bool',
  'platform.status': 'bool',
  'modules.send': 'bool',
  'modules.wallet': 'bool',
  'modules.req': 'bool',
  'modules.biz': 'bool',
  'modules.alerts': 'bool',
  'modules.refer': 'bool',
  'modules.chat': 'bool',
  'modules.assistant': 'bool',
  'payin.ob': 'bool',
  'payin.card': 'bool',
  'payin.walletpay': 'bool',
  'payin.apple': 'bool',
  'payin.credit': 'bool',
  'payout.bank': 'bool',
  'payout.mwallet': 'bool',
  'payout.cash': 'bool',
  'kyc.idfirst': 'bool',
  'kyc.live': 'bool',
  'kyc.poa': 'bool',
  'kyc.auto': 'bool',
  'kyc.tier1': 'money',
  'kyc.tier2': 'money',
  'limits.min': 'money',
  'limits.max': 'money',
  'limits.lock': 'minutes',
  'limits.cap': 'bps',
  'limits.cur': 'enum',
  'limits.wallet_max_t1': 'money',
  'limits.biz_monthly': 'money',
  'limits.circuit_breaker_bps': 'bps',
  'limits.card_declines_block': 'int',
  'security.staff2fa': 'bool',
  'security.cust2fa': 'enum',
  'security.ipallow': 'bool',
  'security.sessstaff': 'minutes',
  'security.sesscust': 'minutes',
  'security.newdev': 'bool',
  'security.pwd': 'int',
  'security.sesscust_web': 'minutes',
  'notify.email': 'bool',
  'notify.sms': 'bool',
  'notify.push': 'bool',
  'notify.wa': 'bool',
  'notify.mkt': 'bool',
  'notify.quiet': 'bool',
  'notify.inbox_retention_months': 'int',
  'notify.chat_hours': 'text',
  'comp.screen': 'bool',
  'comp.fuzzy': 'percent',
  'comp.monitor': 'enum',
  'comp.retain': 'years',
  'comp.export': 'bool',
  'comp.cookie': 'bool',
  'integ.api': 'bool',
  'integ.hooks': 'bool',
  'integ.sandbox': 'bool',
  'integ.oncall_alerts': 'bool',
} as const satisfies Record<string, SettingType>;

export type SettingKey = keyof typeof SETTING_TYPES;

interface ValueOfType {
  bool: boolean;
  text: string;
  enum: string;
  money: Money;
  int: number;
  minutes: number;
  bps: number;
  percent: number;
  years: number;
}

export type SettingValue<K extends SettingKey> = ValueOfType[(typeof SETTING_TYPES)[K]];

export function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(SETTING_TYPES, key);
}

export class InvalidSettingValueError extends Error {
  constructor(key: string) {
    super(`setting ${key} has a value that does not match its type`);
    this.name = 'InvalidSettingValueError';
  }
}

/** Decodes a stored value; anything that does not match the key's type is an error, never a guess. */
export function decodeSetting<K extends SettingKey>(key: K, raw: unknown): SettingValue<K> {
  const type: SettingType = SETTING_TYPES[key];
  const fail = () => new InvalidSettingValueError(key);
  switch (type) {
    case 'bool':
      if (typeof raw !== 'boolean') throw fail();
      return raw as SettingValue<K>;
    case 'text':
    case 'enum':
      if (typeof raw !== 'string' || raw.length === 0) throw fail();
      return raw as SettingValue<K>;
    case 'money': {
      if (typeof raw !== 'object' || raw === null) throw fail();
      const { amount, currency } = raw as { amount?: unknown; currency?: unknown };
      if (typeof amount !== 'string' || !/^(0|[1-9]\d{0,17})$/.test(amount)) throw fail();
      if (typeof currency !== 'string' || !isCurrencyCode(currency)) throw fail();
      return { minor: BigInt(amount), currency } satisfies Money as SettingValue<K>;
    }
    default:
      if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) throw fail();
      return raw as SettingValue<K>;
  }
}
