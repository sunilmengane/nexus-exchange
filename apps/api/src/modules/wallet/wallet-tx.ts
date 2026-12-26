// story: C9-02, C9-04, C9-07 · 07 §12 · 09 §9 wallet.wallet_tx · rules 3, 4
// The wallet transaction store. A status changes only through moveWalletTx: the state machine in
// packages/core checks the move, the update carries the version (optimistic locking), the database
// guard checks it again and writes history, and the outbox event is written in the same transaction.
import {
  AppError,
  initialWalletTxStatus,
  walletTxTransition,
  type WalletCurrency,
  type WalletTxStatus,
  type WalletTxType,
} from '@nexus/core';
import { sql, type Transaction } from '@nexus/db';

export interface WalletTx {
  readonly id: string;
  readonly tenantId: string;
  readonly customerId: string;
  readonly walletId: string;
  readonly type: WalletTxType;
  readonly status: WalletTxStatus;
  readonly amountMinor: bigint;
  readonly currency: WalletCurrency;
  readonly method: 'CARD' | 'OPEN_BANKING' | null;
  readonly relatedId: string | null;
  readonly journalId: string | null;
  readonly holdId: string | null;
  readonly withdrawableAfter: Date | null;
  readonly coolingOffUntil: Date | null;
  readonly providerReference: string | null;
  readonly createdAt: Date;
  readonly version: number;
}

interface Row {
  id: string;
  tenant_id: string;
  customer_id: string;
  wallet_id: string;
  type: WalletTxType;
  status: WalletTxStatus;
  amount_minor: string;
  currency: WalletCurrency;
  method: 'CARD' | 'OPEN_BANKING' | null;
  related_id: string | null;
  journal_id: string | null;
  hold_id: string | null;
  withdrawable_after: Date | null;
  cooling_off_until: Date | null;
  provider_reference: string | null;
  created_at: Date;
  version: number;
}

const COLUMNS = sql`id, tenant_id, customer_id, wallet_id, type, status, amount_minor::text as amount_minor,
  currency, method, related_id, journal_id, hold_id, withdrawable_after, cooling_off_until,
  provider_reference, created_at, version`;

const toTx = (r: Row): WalletTx => ({
  id: r.id,
  tenantId: r.tenant_id,
  customerId: r.customer_id,
  walletId: r.wallet_id,
  type: r.type,
  status: r.status,
  amountMinor: BigInt(r.amount_minor),
  currency: r.currency,
  method: r.method,
  relatedId: r.related_id,
  journalId: r.journal_id,
  holdId: r.hold_id,
  withdrawableAfter: r.withdrawable_after ? new Date(r.withdrawable_after) : null,
  coolingOffUntil: r.cooling_off_until ? new Date(r.cooling_off_until) : null,
  providerReference: r.provider_reference,
  createdAt: new Date(r.created_at),
  version: r.version,
});

export async function outbox(trx: Transaction<unknown>, tx: WalletTx, event: string, extra = {}) {
  await sql`
    insert into jobs.outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
    values (${tx.tenantId}::uuid, 'wallet_tx', ${tx.id}, ${event},
            ${JSON.stringify({
              walletTxId: tx.id,
              walletId: tx.walletId,
              customerId: tx.customerId,
              type: tx.type,
              status: tx.status,
              amount: { amountMinor: tx.amountMinor.toString(), currency: tx.currency },
              ...extra,
            })}::jsonb)`.execute(trx);
}

export interface NewWalletTx {
  readonly id: string;
  readonly tenantId: string;
  readonly customerId: string;
  readonly walletId: string;
  readonly type: WalletTxType;
  readonly amountMinor: bigint;
  readonly currency: WalletCurrency;
  readonly method?: 'CARD' | 'OPEN_BANKING';
  readonly relatedId?: string;
  readonly journalId?: string;
  readonly holdId?: string;
  readonly providerReference?: string;
}

/** Creates a transaction in its first state (07 §12) with its outbox event. */
export async function insertWalletTx(trx: Transaction<unknown>, n: NewWalletTx): Promise<WalletTx> {
  const status = initialWalletTxStatus(n.type);
  const { rows } = await sql<Row>`
    insert into wallet.wallet_tx (id, tenant_id, customer_id, wallet_id, type, status, amount_minor,
      currency, method, related_id, journal_id, hold_id, provider_reference)
    values (${n.id}::uuid, ${n.tenantId}::uuid, ${n.customerId}::uuid, ${n.walletId}::uuid, ${n.type},
      ${status}, ${n.amountMinor}, ${n.currency}, ${n.method ?? null}, ${n.relatedId ?? null}::uuid,
      ${n.journalId ?? null}::uuid, ${n.holdId ?? null}::uuid, ${n.providerReference ?? null})
    returning ${COLUMNS}`.execute(trx);
  const row = rows[0];
  if (!row) throw new Error('wallet_tx: insert returned no row');
  const tx = toTx(row);
  await outbox(trx, tx, `wallet_tx.${status.toLowerCase()}`);
  return tx;
}

/** The transaction, locked for the rest of the caller's transaction; null when unknown. */
export async function lockWalletTx(
  trx: Transaction<unknown>,
  tenantId: string,
  id: string,
): Promise<WalletTx | null> {
  const { rows } = await sql<Row>`
    select ${COLUMNS} from wallet.wallet_tx
    where id = ${id}::uuid and tenant_id = ${tenantId}::uuid for update`.execute(trx);
  return rows[0] ? toTx(rows[0]) : null;
}

export interface WalletTxPatch {
  readonly journalId?: string;
  readonly holdId?: string;
  readonly withdrawableAfter?: Date;
  readonly coolingOffUntil?: Date;
  readonly providerReference?: string;
  readonly failureCode?: string;
}

/** 07 §12: moves the transaction (rule 3) and writes wallet_tx.<status> to the outbox. */
export async function moveWalletTx(
  trx: Transaction<unknown>,
  tx: WalletTx,
  to: WalletTxStatus,
  patch: WalletTxPatch = {},
  extraEvents: readonly string[] = [],
): Promise<WalletTx> {
  const t = walletTxTransition(tx.type, tx.status, to);
  const { rows } = await sql<Row>`
    update wallet.wallet_tx set
      status = ${to},
      version = version + 1,
      journal_id = coalesce(journal_id, ${patch.journalId ?? null}::uuid),
      hold_id = coalesce(hold_id, ${patch.holdId ?? null}::uuid),
      withdrawable_after = coalesce(withdrawable_after, ${patch.withdrawableAfter ?? null}::timestamptz),
      cooling_off_until = coalesce(${patch.coolingOffUntil ?? null}::timestamptz, cooling_off_until),
      provider_reference = coalesce(provider_reference, ${patch.providerReference ?? null}),
      failure_code = coalesce(${patch.failureCode ?? null}, failure_code)
    where id = ${tx.id}::uuid and version = ${tx.version}
    returning ${COLUMNS}`.execute(trx);
  const row = rows[0];
  if (!row) throw new AppError('CONFLICT_VERSION');
  const moved = toTx(row);
  await outbox(trx, moved, t.outboxEvent, { from: t.from, to: t.to });
  for (const event of extraEvents) await outbox(trx, moved, event);
  return moved;
}

/** Σ amounts of a wallet's top-ups still being paid (they count against the cap, BR-WL-11). */
export async function pendingTopUpsMinor(
  trx: Transaction<unknown>,
  walletId: string,
  /** Older PENDING top-ups no longer count: their payment can no longer be confirmed (OQ-285). */
  startedAfter: Date,
): Promise<bigint> {
  const { rows } = await sql<{ total: string }>`
    select coalesce(sum(amount_minor), 0)::text as total from wallet.wallet_tx
    where wallet_id = ${walletId}::uuid and type = 'TOPUP' and status = 'PENDING'
      and created_at > ${startedAfter}::timestamptz`.execute(trx);
  return BigInt(rows[0]?.total ?? '0');
}

/** BR-WL-06: the wallet's settled card top-ups whose hold has not ended at `now`. */
export async function topUpsInHold(
  trx: Transaction<unknown>,
  walletId: string,
  now: Date,
): Promise<{ amountMinor: bigint; withdrawableAfter: Date }[]> {
  const { rows } = await sql<{ amount_minor: string; withdrawable_after: Date }>`
    select amount_minor::text as amount_minor, withdrawable_after from wallet.wallet_tx
    where wallet_id = ${walletId}::uuid and type = 'TOPUP' and status = 'COMPLETED'
      and withdrawable_after > ${now}`.execute(trx);
  return rows.map((r) => ({
    amountMinor: BigInt(r.amount_minor),
    withdrawableAfter: new Date(r.withdrawable_after),
  }));
}
