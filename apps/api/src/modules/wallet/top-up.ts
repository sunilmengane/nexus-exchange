// story: C9-02, C9-08 · screens M22, W05 · 11 §3 POST /customer/wallets/{ccy}/top-ups 🔐 ·
// 10 §3 P-11 · 07 §12 · BR-WL-02, BR-WL-06, BR-WL-10, BR-WL-11 · EC-WL-02, EC-WL-07 · rules 2, 3, 5, 10
// Adding money to a wallet by debit card:
//   1. refused before anything is paid when the wallet is switched off for the tenant (EC-WL-07),
//      the customer is not active, or the amount is past the cap (EC-WL-02, WALLET_CAP_EXCEEDED
//      with the allowed maximum);
//   2. one transaction (inside the payments module's, which then creates the intent): the wallet
//      is opened if new, locked, the cap checked again (two top-ups cannot both pass), the step-up
//      token spent, and the TOPUP transaction written PENDING. The payment intent's purpose is
//      WALLET_TOPUP and its purpose id is the transaction;
//   3. the payments module calls the acquirer (deterministic reference: the intent id).
// When the payment event arrives (onTopUpPaymentEvent), a capture posts P-11 once (key
// WALLET_TOPUP:{walletTxId}) and completes the transaction with its BR-WL-06 hold end; a failure marks
// it FAILED and posts nothing. The fee is nil (C9-08).
// OQ-281 (Finance): P-11 debits SAFEGUARD_BANK, but card money lands in PAYIN_CLEARING_{PROVIDER}
// first (P-01). The default debits PAYIN_CLEARING, the same account as P-01; the sweep moves it on.
import {
  AppError,
  checkTopUpCap,
  walletCapSettingKey,
  withdrawableAfter,
  type Money,
  type WalletCurrency,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import type { AuditRequestMeta } from '../audit';
import { sendingProfile } from '../customers';
import type { CardPort } from '../integrations';
import { LedgerService } from '../ledger';
import {
  paymentFacts,
  startCardPayment,
  type CardChoice,
  type CardPaymentOutcome,
} from '../payments';
import { readSetting, type SettingsService, type SwitchResolver } from '../platform-settings';
import { listVerifiedDomains } from '../tenancy';
import type { TenantKeys } from '../../security';
import { walletLimits } from './limits';
import { findWallet, openWallet } from './wallets';
import { insertWalletTx, lockWalletTx, moveWalletTx, outbox, type WalletTx } from './wallet-tx';

export interface TopUpDeps {
  readonly card?: CardPort;
  readonly settings: Pick<SettingsService, 'get'>;
  /** modules.wallet (EC-WL-07); without it new top-ups are refused (a switch not read is Off). */
  readonly switches?: SwitchResolver;
  /** CONNECTOR_MODE: `mock` allows the local-development return URLs (OQ-73). */
  readonly connectorMode?: string | undefined;
  readonly now?: () => Date;
}

type StepUp = (trx: Transaction<unknown>) => Promise<void>;
type Run = <T>(fn: (trx: Transaction<unknown>, keys: TenantKeys) => Promise<T>) => Promise<T>;

export interface TopUpRequest {
  readonly walletTxId: string;
  readonly currency: WalletCurrency;
  readonly amountMinor: bigint;
  readonly method: 'CARD' | 'OPEN_BANKING';
  readonly card?: CardChoice;
  readonly returnUrl: string;
  readonly stepUp: StepUp;
}

export interface StartedTopUp {
  readonly walletTxId: string;
  readonly outcome: CardPaymentOutcome;
}

/** BR-WL-11 inside a transaction: the customer's cap less balance and pending top-ups. */
async function checkCap(
  trx: Transaction<unknown>,
  deps: TopUpDeps,
  customerId: string,
  amount: Money & { currency: WalletCurrency },
) {
  const wallet = await findWallet(trx, customerId, amount.currency);
  const limits = await walletLimits(trx, deps.settings, customerId, amount.currency, wallet);
  checkTopUpCap(amount, limits.headroomMinor);
}

async function claim(
  trx: Transaction<unknown>,
  deps: TopUpDeps,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  req: TopUpRequest,
): Promise<Money> {
  const customerId = ctx.customerId ?? '';
  const profile = await sendingProfile(trx, customerId);
  if (profile?.status === 'FROZEN') throw new AppError('CUSTOMER_FROZEN');
  if (profile?.status !== 'ACTIVE') throw new AppError('CUSTOMER_NOT_ACTIVE');
  const wallet = await openWallet(trx, ctx, meta, customerId, req.currency);
  if (wallet.status !== 'ACTIVE') {
    throw new AppError('INVALID_STATE_TRANSITION', { detail: 'this wallet cannot take money now' });
  }
  // Two top-ups of one wallet are checked one after the other (the cap counts pending ones).
  await sql`select pg_advisory_xact_lock(hashtextextended(${`wallet:${wallet.id}`}, 0))`.execute(
    trx,
  );
  const amount = { minor: req.amountMinor, currency: req.currency };
  await checkCap(trx, deps, customerId, amount);
  await req.stepUp(trx);
  await insertWalletTx(trx, {
    id: req.walletTxId,
    tenantId: ctx.tenantId,
    customerId,
    walletId: wallet.id,
    type: 'TOPUP',
    amountMinor: req.amountMinor,
    currency: req.currency,
    method: req.method,
  });
  return amount;
}

export async function startTopUp(
  deps: TopUpDeps,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  req: TopUpRequest,
  run: Run,
): Promise<StartedTopUp> {
  if (!ctx.customerId) throw new AppError('FORBIDDEN');
  const on = deps.switches
    ? await deps.switches.isEnabled('modules.wallet', {
        tenantId: ctx.tenantId,
        customerType: 'ANY',
      })
    : false;
  if (!on) throw new AppError('MODULE_DISABLED');
  // OQ-283: Pay by bank top-ups wait for the Open Banking pay-in (plan Task 6).
  if (req.method !== 'CARD' || !req.card || !deps.card) {
    throw new AppError('PAYMENT_METHOD_UNAVAILABLE');
  }
  if (!(await deps.settings.get('payin.card'))) throw new AppError('PAYMENT_METHOD_UNAVAILABLE');
  // EC-WL-02: refused before anything is paid (and checked again under the wallet lock below).
  const customerId = ctx.customerId;
  await run((trx) =>
    checkCap(trx, deps, customerId, { minor: req.amountMinor, currency: req.currency }),
  );
  const domains = await run((trx) => listVerifiedDomains(trx, ctx.tenantId));
  const now = deps.now ?? (() => new Date());
  const outcome = await startCardPayment(
    deps.card,
    ctx,
    meta,
    {
      purpose: 'WALLET_TOPUP',
      purposeId: req.walletTxId,
      amount: (trx) => claim(trx, deps, ctx, meta, req),
      card: req.card,
      returnUrl: req.returnUrl,
      returnUrlPolicy: { domains, localDevelopment: deps.connectorMode === 'mock' },
    },
    {
      // BR-WL-12, rule 12: wallet top-ups are by debit card only, whatever payin.credit says.
      creditAllowed: false,
      declinesBeforeBlock: await deps.settings.get('limits.card_declines_block'),
    },
    run,
    now,
  );
  return { walletTxId: req.walletTxId, outcome };
}

/** Would crediting this top-up take the wallet past its tier cap (BR-WL-11)? */
async function overCap(trx: Transaction<unknown>, tx: WalletTx): Promise<boolean> {
  const profile = await sendingProfile(trx, tx.customerId);
  const cap = await readSetting(trx, walletCapSettingKey(profile?.kycTier ?? null));
  const capMinor = cap.currency === tx.currency ? cap.minor : 0n;
  const account = await LedgerService.resolvePlatformAccount(trx, 'CUSTOMER_WALLET', {
    currency: tx.currency,
    tenantId: tx.tenantId,
    customerId: tx.customerId,
  });
  const posted = (await LedgerService.balance(trx, account.id))?.postedMinor ?? 0n;
  return posted + tx.amountMinor > capMinor;
}

/** The payment ended without money (07 §2): the top-up fails (OQ-285: expired or cancelled too). */
export const FAILED_EVENTS: ReadonlySet<string> = new Set([
  'payment.failed',
  'payment.expired',
  'payment.cancelled',
]);

/** 10 §2: the ledger's provider code, e.g. mock-card -> MOCK_CARD (as P-01). */
const providerCode = (provider: string) => provider.toUpperCase().replace(/[^A-Z0-9]+/g, '_');

export interface TopUpPaymentEvent {
  readonly event_type: string;
  readonly tenant_id: string | null;
  readonly payload: Record<string, unknown>;
}

/**
 * The worker's consumer (app_platform transaction): payment.captured completes the top-up with
 * P-11, payment.failed fails it. Idempotent: the transaction is locked and must still be PENDING,
 * and the journal's key is WALLET_TOPUP:{walletTxId}.
 */
export async function onTopUpPaymentEvent(
  trx: Transaction<unknown>,
  event: TopUpPaymentEvent,
  now: Date = new Date(),
): Promise<void> {
  const tenantId = event.tenant_id;
  const intentId = event.payload['paymentIntentId'];
  if (!tenantId || event.payload['purpose'] !== 'WALLET_TOPUP' || typeof intentId !== 'string') {
    return;
  }
  const intent = await paymentFacts(trx, tenantId, intentId);
  if (!intent || intent.purpose !== 'WALLET_TOPUP') return;
  const tx = await lockWalletTx(trx, tenantId, intent.purposeId);
  if (!tx || tx.type !== 'TOPUP') return;
  // OQ-286: money taken for a top-up that cannot be credited. Never credited automatically: a
  // persisted alert for Ops and reconciliation (the money waits in PAYIN_CLEARING), raised once.
  const lateCapture = async (failed: typeof tx, reason: string) => {
    const { rows } = await sql<{ n: number }>`
      select count(*)::int as n from jobs.outbox_event
      where aggregate_type = 'wallet_tx' and aggregate_id = ${failed.id}
        and event_type = 'wallet_tx.late_capture'`.execute(trx);
    if ((rows[0]?.n ?? 0) > 0) return;
    await outbox(trx, failed, 'wallet_tx.late_capture', {
      paymentIntentId: intentId,
      amountMinor: intent.amount.minor.toString(),
      currency: intent.amount.currency,
      provider: intent.provider,
      reason,
    });
  };
  if (tx.status === 'FAILED' && event.event_type === 'payment.captured') {
    await lateCapture(tx, 'TOP_UP_FAILED');
    return;
  }
  if (tx.status !== 'PENDING') return; // replayed, or already decided
  if (FAILED_EVENTS.has(event.event_type)) {
    await moveWalletTx(trx, tx, 'FAILED', {
      failureCode: event.event_type === 'payment.failed' ? 'PAYMENT_FAILED' : 'PAYMENT_EXPIRED',
    });
    return;
  }
  if (event.event_type !== 'payment.captured') return;
  if (intent.status !== 'CAPTURED' && intent.status !== 'SETTLED') return;
  if (intent.amount.minor !== tx.amountMinor || intent.amount.currency !== tx.currency) {
    throw new Error(`top-up ${tx.id}: the payment is not the amount of the top-up`);
  }
  // BR-WL-11 checked again: money that arrived meanwhile may have filled the cap (OQ-288).
  if (await overCap(trx, tx)) {
    const failed = await moveWalletTx(trx, tx, 'FAILED', { failureCode: 'WALLET_CAP_EXCEEDED' });
    await lateCapture(failed, 'WALLET_CAP_EXCEEDED');
    return;
  }
  const clearing = await LedgerService.resolvePlatformAccount(trx, 'PAYIN_CLEARING', {
    currency: tx.currency,
    provider: providerCode(intent.provider),
  });
  const wallet = await LedgerService.resolvePlatformAccount(trx, 'CUSTOMER_WALLET', {
    currency: tx.currency,
    tenantId,
    customerId: tx.customerId,
  });
  const journalId = await LedgerService.postPlatform(trx, {
    // 10 §1.3: {event_type}:{reference_id} (the plan's TOPUP:{id} would be refused).
    idempotencyKey: `WALLET_TOPUP:${tx.id}`,
    eventType: 'WALLET_TOPUP',
    tenantId,
    reference: { type: 'wallet_tx', id: tx.id },
    lines: [
      { account: clearing, side: 'DEBIT', amountMinor: tx.amountMinor, currency: tx.currency },
      { account: wallet, side: 'CREDIT', amountMinor: tx.amountMinor, currency: tx.currency },
    ],
  });
  const holdHours = await readSetting(trx, 'wallet.card_topup_hold_hours');
  await moveWalletTx(
    trx,
    tx,
    'COMPLETED',
    { journalId, withdrawableAfter: withdrawableAfter(tx.method ?? 'CARD', now, holdHours) },
    // 11 §6: the customer-facing wallet.credited event (its message: OQ-284).
    ['wallet.credited'],
  );
}
