// story: P7-01, C9-01 · screens M21, W05 · 09 §9 · 10 §2, §5 · BR-WL-01, BR-WL-03 · rules 1, 2, 4, 11, 13
// A customer's wallets, inside their withTenant() transaction (RLS: a customer sees only their own).
// The wallet row is the handle; the money is the ledger account's balance, read through
// LedgerService (rule 13: this module never reads ledger tables), so the numbers shown are the
// ledger's numbers (rule 2). Available = posted − held: money reserved for a transfer that is being
// paid (P-02 hold) is not available to spend again (BR-WL-03).
import { WALLET_CURRENCIES, type CurrencyCode, type WalletCurrency } from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import { recordAudit, type AuditDb, type AuditRequestMeta } from '../audit';
import { LedgerService } from '../ledger';

export type WalletStatus = 'ACTIVE' | 'FROZEN' | 'CLOSED';

export interface WalletBalance {
  /** null until the customer first uses this currency (nothing is opened by reading). */
  readonly id: string | null;
  readonly currency: WalletCurrency;
  readonly status: WalletStatus;
  /** Minor units (rule 1). balance = available + reserved. */
  readonly balanceMinor: bigint;
  readonly availableMinor: bigint;
  /** Held for transfers being paid from the wallet (BR-WL-12). */
  readonly reservedMinor: bigint;
}

interface Row {
  id: string;
  currency: string;
  status: WalletStatus;
  ledger_account_id: string;
}

/** Every wallet currency (GBP first), opened or not; a currency not yet used reads 0. */
export async function listWallets(trx: Transaction<unknown>): Promise<WalletBalance[]> {
  const { rows } = await sql<Row>`
    select id, currency, status, ledger_account_id from wallet.wallet`.execute(trx);
  const byCurrency = new Map(rows.map((r) => [r.currency, r]));
  return Promise.all(
    WALLET_CURRENCIES.map(async (currency): Promise<WalletBalance> => {
      const row = byCurrency.get(currency);
      if (!row) {
        return {
          id: null,
          currency,
          status: 'ACTIVE',
          balanceMinor: 0n,
          availableMinor: 0n,
          reservedMinor: 0n,
        };
      }
      const balance = await LedgerService.balance(trx, row.ledger_account_id);
      return {
        id: row.id,
        currency,
        status: row.status,
        balanceMinor: balance?.postedMinor ?? 0n,
        availableMinor: balance?.availableMinor ?? 0n,
        reservedMinor: balance?.heldMinor ?? 0n,
      };
    }),
  );
}

export interface OpenedWallet {
  readonly id: string;
  readonly currency: WalletCurrency;
  readonly status: WalletStatus;
  readonly ledgerAccountId: string;
}

/**
 * The customer's wallet in `currency`, opened (with its CUSTOMER_WALLET ledger account) if it does
 * not exist yet. Safe to call twice, also concurrently: the second call returns the same wallet.
 * Callers: top-ups (C9-02) and refunds to wallet; reading never opens a wallet.
 */
export async function openWallet(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  meta: AuditRequestMeta,
  customerId: string,
  currency: WalletCurrency,
): Promise<OpenedWallet> {
  const account = await LedgerService.resolveAccount(trx, 'CUSTOMER_WALLET', {
    currency: currency satisfies CurrencyCode,
    tenantId: ctx.tenantId,
    customerId,
  });
  const { rows: created } = await sql<Row>`
    insert into wallet.wallet (tenant_id, customer_id, currency, ledger_account_id)
    values (${ctx.tenantId}, ${customerId}, ${currency}, ${account.id})
    on conflict (customer_id, currency) do nothing
    returning id, currency, status, ledger_account_id`.execute(trx);
  const fresh = created[0];
  if (fresh) {
    await recordAudit(trx as Transaction<AuditDb>, ctx, meta, {
      action: 'wallet.open',
      targetType: 'wallet',
      targetId: fresh.id,
      after: { currency, status: fresh.status },
    });
  }
  const row =
    fresh ??
    (
      await sql<Row>`
        select id, currency, status, ledger_account_id from wallet.wallet
        where customer_id = ${customerId} and currency = ${currency}`.execute(trx)
    ).rows[0];
  if (!row) throw new Error('wallet: open returned no wallet');
  return { id: row.id, currency, status: row.status, ledgerAccountId: row.ledger_account_id };
}

/** The customer's wallet in `currency`, or null when not opened yet (reading never opens one). */
export async function findWallet(
  trx: Transaction<unknown>,
  customerId: string,
  currency: WalletCurrency,
): Promise<{ id: string; ledgerAccountId: string; status: WalletStatus } | null> {
  const { rows } = await sql<Row>`
    select id, currency, status, ledger_account_id from wallet.wallet
    where customer_id = ${customerId}::uuid and currency = ${currency}`.execute(trx);
  const r = rows[0];
  return r ? { id: r.id, ledgerAccountId: r.ledger_account_id, status: r.status } : null;
}
