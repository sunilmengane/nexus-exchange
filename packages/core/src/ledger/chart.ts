// story: P3-01a · 10 §2 (chart of accounts) · 09 §10 ledger.account · CLAUDE.md rule 2
// The account templates of 10 §2 as data. Accounts are created lazily from a template plus its
// dimensions (LedgerAccountResolver, P3-01c); the code built here is the account's unique key and
// is rebuilt identically by ledger.ensure_account() in the database (P3-01b), so keep them in step.
//
// Code format: TEMPLATE[:dimension]:CCY, e.g. SAFEGUARD_BANK:GBP, TRANSFER_PAYABLE:{tenantId}:GBP,
// CUSTOMER_WALLET:{tenantId}:{customerId}:GBP, PAYIN_CLEARING:{PROVIDER}:GBP, PAYOUT_PREFUND:{PARTNER}:NGN.
// ':' separates parts because template names contain '_' and uuids contain '-'.
import { isCurrencyCode, type CurrencyCode } from '../money';

export const ACCOUNT_TYPES = ['ASSET', 'LIABILITY', 'REVENUE', 'EXPENSE', 'EQUITY'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const ENTRY_SIDES = ['DEBIT', 'CREDIT'] as const;
export type EntrySide = (typeof ENTRY_SIDES)[number];

export const ACCOUNT_SCOPES = ['PLATFORM', 'TENANT', 'CUSTOMER'] as const;
export type AccountScope = (typeof ACCOUNT_SCOPES)[number];

/** Account status (P3-01 plan, decision 3): only ACTIVE accounts take postings. */
export const LEDGER_ACCOUNT_STATUSES = ['ACTIVE', 'FROZEN', 'CLOSED'] as const;
export type LedgerAccountStatus = (typeof LEDGER_ACCOUNT_STATUSES)[number];

/** The extra dimension a platform template is keyed by, besides currency. */
type Keyed = 'provider' | 'partner';

interface TemplateDef {
  readonly type: AccountType;
  readonly normalSide: EntrySide;
  readonly scope: AccountScope;
  readonly keyedBy?: Keyed;
  /** Balance (available, normal side) may never go below zero (10 §8.3; P3-02 decision 2). */
  readonly noNegative?: true;
}

const asset = (scope: AccountScope, keyedBy?: Keyed): TemplateDef =>
  keyedBy
    ? { type: 'ASSET', normalSide: 'DEBIT', scope, keyedBy }
    : { type: 'ASSET', normalSide: 'DEBIT', scope };
const liability = (scope: AccountScope): TemplateDef => ({
  type: 'LIABILITY',
  normalSide: 'CREDIT',
  scope,
});
const revenue: TemplateDef = { type: 'REVENUE', normalSide: 'CREDIT', scope: 'PLATFORM' };
const expense = (scope: AccountScope): TemplateDef => ({
  type: 'EXPENSE',
  normalSide: 'DEBIT',
  scope,
});

/**
 * 10 §2, in its order. Mixed-type rows follow the P3-01 plan (decision 4, approved): FX_PROVIDER is
 * a debit-normal asset that may go negative (payable), FX_TRADING is credit-normal equity, and
 * PLATFORM_ROUNDING and EXP_FX_SLIPPAGE are debit-normal expenses that may hold a credit (gain).
 * WITHDRAWAL_PAYABLE is not a row of the 10 §2 table but is named in P-11 and 10 §7.
 */
export const ACCOUNT_TEMPLATES = {
  SAFEGUARD_BANK: asset('PLATFORM'),
  PAYIN_CLEARING: asset('PLATFORM', 'provider'),
  CARD_ACQUIRER_RECEIVABLE: asset('PLATFORM'),
  FX_PROVIDER: asset('PLATFORM'),
  PAYOUT_PREFUND: { ...asset('PLATFORM', 'partner'), noNegative: true },
  FX_TRADING: { type: 'EQUITY', normalSide: 'CREDIT', scope: 'PLATFORM' },
  TRANSFER_PAYABLE: liability('TENANT'),
  PAYOUT_PAYABLE: liability('TENANT'),
  REFUND_PAYABLE: liability('TENANT'),
  WITHDRAWAL_PAYABLE: liability('TENANT'),
  CUSTOMER_WALLET: { ...liability('CUSTOMER'), noNegative: true },
  SUSPENSE_UNMATCHED: liability('PLATFORM'),
  DEFERRED_REVENUE: liability('TENANT'),
  REV_CLIENT_FX: revenue,
  REV_CLIENT_FEE: revenue,
  REV_COST_RECOVERY: revenue,
  REV_SUBSCRIPTION: revenue,
  REV_USAGE: revenue,
  REV_SETUP: revenue,
  TENANT_COMMISSION_PAYABLE: liability('TENANT'),
  TENANT_RECEIVABLE: asset('TENANT'),
  VAT_PAYABLE: liability('PLATFORM'),
  EXP_PAYIN_FEES: expense('PLATFORM'),
  EXP_PAYOUT_FEES: expense('PLATFORM'),
  EXP_FX_SLIPPAGE: expense('PLATFORM'),
  EXP_CHARGEBACK_LOSS: expense('PLATFORM'),
  EXP_OPERATIONAL_LOSS: expense('PLATFORM'),
  PROMO_EXPENSE: expense('TENANT'),
  PLATFORM_ROUNDING: expense('PLATFORM'),
} as const satisfies Record<string, TemplateDef>;

export type AccountTemplate = keyof typeof ACCOUNT_TEMPLATES;

export function isAccountTemplate(value: string): value is AccountTemplate {
  return Object.hasOwn(ACCOUNT_TEMPLATES, value);
}

export interface AccountDims {
  readonly currency: CurrencyCode;
  /** TENANT and CUSTOMER scope: the owning tenant. */
  readonly tenantId?: string;
  /** CUSTOMER scope: the customer. */
  readonly customerId?: string;
  /** PAYIN_CLEARING: the pay-in provider code, e.g. "TRUELAYER". */
  readonly provider?: string;
  /** PAYOUT_PREFUND: the payout partner code. */
  readonly partner?: string;
}

export interface AccountSpec {
  readonly code: string;
  readonly template: AccountTemplate;
  readonly type: AccountType;
  readonly normalSide: EntrySide;
  readonly scope: AccountScope;
  readonly currency: CurrencyCode;
  readonly tenantId: string | null;
  readonly customerId: string | null;
}

/** Canonical lower-case uuid, as Postgres prints it (codes must compare byte-for-byte). */
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PARTY_CODE = /^[A-Z][A-Z0-9_]{0,31}$/;

function need(ok: boolean, template: string, what: string): void {
  if (!ok) throw new RangeError(`Account template ${template}: ${what}`);
}

/** The full account definition for a template and its dimensions. Throws RangeError on misuse. */
export function accountSpec(template: AccountTemplate, dims: AccountDims): AccountSpec {
  need(isAccountTemplate(template), template, 'unknown template');
  const def: TemplateDef = ACCOUNT_TEMPLATES[template];
  need(isCurrencyCode(dims.currency), template, `unknown currency "${dims.currency}"`);

  const tenantScoped = def.scope !== 'PLATFORM';
  need(
    tenantScoped === (dims.tenantId !== undefined),
    template,
    tenantScoped ? 'tenantId required' : 'tenantId not allowed',
  );
  if (dims.tenantId !== undefined)
    need(UUID_PATTERN.test(dims.tenantId), template, 'tenantId must be a lower-case uuid');

  const customerScoped = def.scope === 'CUSTOMER';
  need(
    customerScoped === (dims.customerId !== undefined),
    template,
    customerScoped ? 'customerId required' : 'customerId not allowed',
  );
  if (dims.customerId !== undefined)
    need(UUID_PATTERN.test(dims.customerId), template, 'customerId must be a lower-case uuid');

  for (const key of ['provider', 'partner'] as const) {
    const wanted = def.keyedBy === key;
    const value = dims[key];
    need(
      wanted === (value !== undefined),
      template,
      wanted ? `${key} required` : `${key} not allowed`,
    );
    if (value !== undefined)
      need(PARTY_CODE.test(value), template, `${key} must match ${PARTY_CODE.source}`);
  }

  // Customer codes carry the tenant too, so one tenant can never claim or probe another tenant's
  // customer account by guessing a customer id (ADR-022, review of #78).
  const dimension =
    def.scope === 'CUSTOMER'
      ? `${dims.tenantId}:${dims.customerId}`
      : def.scope === 'TENANT'
        ? dims.tenantId
        : (dims.provider ?? dims.partner);
  const code = [template, dimension, dims.currency].filter((p) => p !== undefined).join(':');

  return {
    code,
    template,
    type: def.type,
    normalSide: def.normalSide,
    scope: def.scope,
    currency: dims.currency,
    tenantId: dims.tenantId ?? null,
    customerId: dims.customerId ?? null,
  };
}

/** The unique account code for a template and its dimensions (see the file header). */
export function accountCode(template: AccountTemplate, dims: AccountDims): string {
  return accountSpec(template, dims).code;
}
