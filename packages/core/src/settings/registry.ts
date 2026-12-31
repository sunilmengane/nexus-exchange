// story: P21-01 · 25 §2 (catalogue) · BR-ST-04 · CLAUDE.md rule 10 ("settings over code")
// The typed shape of every platform setting: type, default, min/max and options, as seeded in
// platform.setting (migration 20261130122100). The database is the source of the live value; this
// registry gives code a typed getter and the default to fall back on. An integration test checks
// it against the seeded rows, so the two cannot drift apart.
import type { Money } from '../money';

export type SettingType =
  'bool' | 'text' | 'enum' | 'money' | 'int' | 'minutes' | 'bps' | 'percent' | 'years';

/** Whole-number types. Values are exact integers (never fractions), so a JS number is safe. */
export type WholeNumberType = Extract<SettingType, 'int' | 'minutes' | 'bps' | 'percent' | 'years'>;

/**
 * BR-ST-01 / 25 "Overrides tenant switches": an on/off module that each tenant (and its plan) can
 * also switch off. Its effective value is platform AND plan AND tenant (P21-02, effective.ts).
 */
export interface TenantSwitchSettingDef extends BoolSettingDef {
  readonly tenantSwitch: true;
}
export interface BoolSettingDef {
  readonly type: 'bool';
  readonly default: boolean;
}
export interface TextSettingDef {
  readonly type: 'text';
  readonly default: string;
}
export interface EnumSettingDef<O extends string = string> {
  readonly type: 'enum';
  readonly default: O;
  readonly options: readonly O[];
}
export interface MoneySettingDef {
  readonly type: 'money';
  readonly default: Money;
  /** Minor units (BR-ST-04). */
  readonly min?: bigint;
  readonly max?: bigint;
}
export interface WholeNumberSettingDef {
  readonly type: WholeNumberType;
  readonly default: number;
  readonly min?: number;
  readonly max?: number;
  readonly options?: readonly number[];
}

export type SettingDef =
  BoolSettingDef | TextSettingDef | EnumSettingDef | MoneySettingDef | WholeNumberSettingDef;

const bool = (value: boolean): BoolSettingDef => ({ type: 'bool', default: value });
const tenantSwitch = (value: boolean): TenantSwitchSettingDef => ({
  type: 'bool',
  default: value,
  tenantSwitch: true,
});
const text = (value: string): TextSettingDef => ({ type: 'text', default: value });
const choice = <const O extends string>(value: O, options: readonly O[]): EnumSettingDef<O> => ({
  type: 'enum',
  default: value,
  options,
});
const gbp = (minor: bigint): MoneySettingDef => ({
  type: 'money',
  default: { minor, currency: 'GBP' },
});
const whole = (
  type: WholeNumberType,
  value: number,
  rails: Pick<WholeNumberSettingDef, 'min' | 'max' | 'options'> = {},
): WholeNumberSettingDef => ({ type, default: value, ...rails });

/** 25 §2, in catalogue order. BR-ST-08: the four "Default OFF in prod" switches carry Off. */
export const SETTINGS = {
  // 2.1 Platform and maintenance
  'platform.maint': bool(false),
  'platform.maintmsg': text("We're making improvements. Sending will be back by 06:00 UK time."),
  'platform.signup': bool(true),
  'platform.demo': bool(true),
  'platform.tro': bool(false),
  'platform.status': bool(true),
  // Added with P21-03 (BR-AP-02 [CONFIG]): hours before a pending approval request expires.
  'platform.approval_ttl_hours': whole('int', 72, { min: 1, max: 720 }),
  // 2.2 Customer app modules
  'modules.send': tenantSwitch(true),
  'modules.wallet': tenantSwitch(true),
  'modules.req': tenantSwitch(false), // BR-ST-08: Off in prod until OQ-37
  'modules.biz': tenantSwitch(true),
  'modules.alerts': tenantSwitch(true),
  'modules.refer': tenantSwitch(false),
  'modules.chat': tenantSwitch(true),
  'modules.assistant': tenantSwitch(false),
  // 2.3 Pay-in methods
  'payin.ob': bool(true),
  'payin.card': bool(true),
  'payin.walletpay': bool(true),
  'payin.apple': bool(false),
  'payin.credit': bool(false),
  // 2.4 Payout methods
  'payout.bank': bool(true),
  'payout.mwallet': bool(false), // BR-ST-08: Off in prod until OQ-40 (CF-22)
  'payout.cash': bool(false),
  // P4-04, BR-TR-24: a partner call that takes longer counts as unknown (Placeholder, OQ-88)
  'payout.call_timeout_seconds': whole('int', 30, { min: 5, max: 120 }),
  // P4-04 review, OQ-88 g: how long a reference replaced after "not found" is still watched (Placeholder)
  'payout.late_watch_hours': whole('int', 72, { min: 1, max: 720 }),
  // 2.5 Identity checks
  'kyc.idfirst': bool(true),
  'kyc.live': bool(true),
  'kyc.poa': bool(true),
  'kyc.auto': bool(true),
  'kyc.tier1': gbp(100_000n),
  'kyc.tier2': gbp(1_500_000n),
  // P9-04: the rest of 06 §6.1, per transfer and rolling 365 days (Placeholders for the MLRO, OQ-27)
  'kyc.tier1_per_transfer': gbp(100_000n),
  'kyc.tier1_yearly': gbp(1_200_000n),
  'kyc.tier2_per_transfer': gbp(1_500_000n),
  'kyc.tier2_yearly': gbp(10_000_000n),
  'kyc.tier3_per_transfer': gbp(2_500_000n),
  'kyc.tier3_monthly': gbp(6_000_000n),
  'kyc.tier3_yearly': gbp(50_000_000n),
  'kyc.kyb_decision_days': whole('int', 2, { min: 1, max: 20 }),
  // C3-01, BR-KYC-07: failed ID checks before onboarding is rejected (Placeholder, MLRO)
  'kyc.max_attempts': whole('int', 3, { min: 1, max: 10 }),
  // C3-01 step 2: years of address history before no previous address is asked (Placeholder, MLRO)
  'kyc.address_history_years': whole('years', 3, { min: 0, max: 10 }),
  // 2.6 Limits and pricing
  'limits.min': gbp(200n),
  'limits.max': gbp(2_500_000n),
  'limits.lock': whole('minutes', 15, { options: [10, 15, 30] }),
  'limits.cap': whole('bps', 100, { min: 0, max: 300 }),
  'limits.cur': choice('GBP', ['GBP', 'EUR']),
  'limits.wallet_max_t1': gbp(1_000_000n),
  // C9-02 (BR-WL-11, OQ-280): 25 has no T2 / T3 cap; Placeholders at the T1 value until MLRO/Finance set them
  'limits.wallet_max_t2': gbp(1_000_000n),
  'limits.wallet_max_t3': gbp(1_000_000n),
  'limits.biz_monthly': gbp(6_000_000n),
  'limits.circuit_breaker_bps': whole('bps', 200),
  'limits.card_declines_block': whole('int', 3),
  // C7-09 (BR-TR-12, OQ-16): the spec default, still to be confirmed by Finance (Placeholder).
  'limits.requote_tolerance_bps': whole('bps', 25, { min: 0, max: 500 }),
  // 2.7 Security
  'security.staff2fa': bool(true),
  'security.cust2fa': choice('REQUIRED', ['REQUIRED', 'OPTIONAL']),
  'security.ipallow': bool(true),
  'security.sessstaff': whole('minutes', 15, { options: [5, 15, 30, 60] }),
  'security.sesscust': whole('minutes', 5, { options: [2, 5, 10] }),
  'security.newdev': bool(true),
  'security.pwd': whole('int', 12, { min: 12 }),
  'security.sesscust_web': whole('minutes', 15, { options: [5, 15, 30] }),
  // P1-03 (11 §3, 13 §2): step-up code and token life, and the wrong codes a challenge survives.
  'security.stepup_ttl_seconds': whole('int', 300, { min: 60, max: 900 }),
  'security.stepup_max_attempts': whole('int', 5, { min: 3, max: 10 }),
  // P1-03 review: new step-up challenges per person per hour (guessing across challenges), and how
  // long asking again reuses the open challenge instead of sending a second code.
  'security.stepup_max_challenges_per_hour': whole('int', 10, { min: 3, max: 30 }),
  'security.stepup_reuse_window_seconds': whole('int', 60, { min: 10, max: 300 }),
  // C2-01 (BR-SE-02): one-time codes for sign-up and password reset: valid 10 minutes, 5 tries,
  // resend after 60 s, at most 5 an hour per person and channel (guessing across resends). The
  // guard rails are ours (OQ-110).
  'security.otp_ttl_seconds': whole('int', 600, { min: 120, max: 1800 }),
  'security.otp_max_attempts': whole('int', 5, { min: 3, max: 10 }),
  'security.otp_resend_seconds': whole('int', 60, { min: 30, max: 300 }),
  'security.otp_max_per_hour': whole('int', 5, { min: 3, max: 20 }),
  // C2-05 (BR-AML-16 [CONFIG], Placeholders): after a security change, transfers are capped at
  // security.ato_limit for security.ato_hours.
  'security.ato_hours': whole('int', 24, { min: 1, max: 168 }),
  'security.ato_limit': gbp(50_000n),
  // C2-01: sign-up attempts per IP address and per email per hour (429 above). No spec value:
  // Placeholders (OQ-140).
  'security.signup_per_ip_hour': whole('int', 10, { min: 3, max: 100 }),
  'security.signup_per_email_hour': whole('int', 5, { min: 2, max: 20 }),
  'security.signup_pending_hours': whole('int', 24, { min: 1, max: 168 }),
  // 2.8 Notifications
  'notify.email': bool(true),
  'notify.sms': bool(true),
  'notify.push': bool(true),
  'notify.wa': bool(false),
  'notify.mkt': bool(false),
  'notify.quiet': bool(true),
  'notify.inbox_retention_months': whole('int', 12),
  'notify.chat_hours': text('08:00–22:00 UK'),
  // 2.9 Compliance
  'comp.screen': bool(true),
  'comp.fuzzy': whole('percent', 85, { options: [80, 85, 90] }),
  'comp.monitor': choice('DAILY', ['DAILY', 'WEEKLY']),
  'comp.retain': whole('years', 6, { min: 5 }),
  'comp.export': bool(true),
  'comp.cookie': bool(true),
  // 2.10 Integrations
  'integ.api': bool(false),
  'integ.hooks': bool(false), // BR-ST-08: Off in prod until built
  'integ.sandbox': bool(true),
  'integ.oncall_alerts': bool(true),
  // 2.11 Transfer timers (P4-03, 07 §1.3)
  'transfer.payment_timeout_hours': whole('int', 24, { min: 1, max: 72 }),
  'transfer.decision_timeout_hours': whole('int', 48, { min: 1, max: 168 }),
  'transfer.taking_longer_hours': whole('int', 24, { min: 1, max: 168 }),
  // 2.12 Card payments (C8-02, EC-PI-08): how long an intent may wait before we ask the acquirer
  'payments.card_unconfirmed_minutes': whole('minutes', 15, { min: 5, max: 120 }),
  'payments.card_unconfirmed_max_hours': whole('int', 24, { min: 1, max: 72 }),
  // P6-02: money captured that funds nothing is refunded to the payer after this many business days (10 §3 P-12)
  'payments.unmatched_refund_days': whole('int', 5, { min: 1, max: 30 }),
  // 2.13 Refunds (P6-04): BR-RF-08 second approver above this; OQ-17 fee after FX (Placeholder, OQ-86)
  'refund.maker_checker_threshold_gbp': gbp(100_000n),
  'refund.fee_refund_after_fx': bool(true),
  // 2.14 Reconciliation (P13-02, OQ-96 a): fuzzy match window, business days (Placeholder, Finance)
  'recon.match_window_business_days': whole('int', 1, { min: 0, max: 5 }),
  // 2.15 Compliance cases (P8-03, OQ-75; Placeholders, OQ-90)
  'comp.sla_first_line_hours': whole('int', 24, { min: 1, max: 168 }),
  'comp.sla_mlro_hours': whole('int', 72, { min: 1, max: 336 }),
  'comp.screening_replay_minutes': whole('minutes', 30, { min: 5, max: 1440 }),
  // 2.16 Wallet (C9-02; BR-WL-06 [CONFIG], Placeholder): card money waits this long before it can be withdrawn
  'wallet.card_topup_hold_hours': whole('int', 72, { min: 0, max: 168 }),
} as const satisfies Record<string, SettingDef>;

export type SettingKey = keyof typeof SETTINGS;

/** The typed value of a setting: get('limits.lock') is a number, get('kyc.tier1') is Money. */
export type SettingValue<K extends SettingKey> = (typeof SETTINGS)[K] extends BoolSettingDef
  ? boolean
  : (typeof SETTINGS)[K] extends EnumSettingDef<infer O>
    ? O
    : (typeof SETTINGS)[K] extends MoneySettingDef
      ? Money
      : (typeof SETTINGS)[K] extends TextSettingDef
        ? string
        : number;

/** Every on/off setting: what a route guard can check (BR-ST-05: modules, pay-in and payout methods). */
export type SwitchKey = {
  [K in SettingKey]: (typeof SETTINGS)[K] extends BoolSettingDef ? K : never;
}[SettingKey];

/** The settings a tenant and its plan can also switch off (25: overrides_tenant). */
export type TenantSwitchKey = {
  [K in SettingKey]: (typeof SETTINGS)[K] extends TenantSwitchSettingDef ? K : never;
}[SettingKey];

export const TENANT_SWITCH_KEYS = (Object.keys(SETTINGS) as SettingKey[]).filter(
  (key): key is TenantSwitchKey => 'tenantSwitch' in SETTINGS[key],
);

export function isTenantSwitchKey(key: string): key is TenantSwitchKey {
  return isSettingKey(key) && 'tenantSwitch' in SETTINGS[key];
}

export const SETTING_KEYS = Object.keys(SETTINGS) as readonly SettingKey[];

export function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(SETTINGS, key);
}
