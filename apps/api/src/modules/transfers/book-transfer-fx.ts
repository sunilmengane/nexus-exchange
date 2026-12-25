// story: P4-01 · 07 §0, §1.2 · 10 §3 P-03 · rules 3, 4, 6, 8, 13
// Buys the currency of a cleared transfer, in the three steps of 07 §0:
//   1. one transaction: the checks (READY_FOR_FX, funds received, screening cleared) and the trade
//      row REQUESTED, committed;
//   2. the provider, outside any transaction: get() by our reference, book() only if it has none;
//   3. one transaction: the result and the trade legs, and, if the transfer is still READY_FOR_FX,
//      P-03 and FX_BOOKED.
// The fx module books and posts; this moves the transfer (08 §4). A provider that cannot say throws,
// so the message is retried (then dead-lettered with an alert) and asked again. A refused booking
// leaves the transfer READY_FOR_FX with an alert: nothing retries it by itself. A person asks for
// ONE re-book (transfer.fx_rebook_requested), which buys again under a new reference `FX-{id}-2`
// (OQ-77a); a second refusal is final until Ops decides what else to do.
import type { TenantContext, Transaction } from '@nexus/db';
import { screeningCleared } from '../compliance';
import {
  MAX_FX_ATTEMPTS,
  allocateTrade,
  executeTrade,
  findTrade,
  fxClientRef,
  recordTradeResult,
  requestTrade,
  type FxTrade,
} from '../fx';
import type { FxTradePort } from '../integrations';
import { quoteRevenue } from '../pricing';
import { advanceTransfer } from './advance';
import { transferForFx, type TransferForFx } from './for-fx';

export interface FxBookingEvent {
  readonly tenant_id: string | null;
  readonly aggregate_id: string;
  /** transfer.fx_rebook_requested asks for the one re-book (OQ-77a). */
  readonly event_type?: string;
}

export const FX_REBOOK_EVENT = 'transfer.fx_rebook_requested';

export interface BookTransferFxDeps {
  readonly trades: FxTradePort;
  /** Runs `fn` in one transaction of its own. */
  readonly transaction: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;
}

/** Ids only (rule 11). */
function alert(name: string, tenantId: string, transferId: string): void {
  console.error(
    JSON.stringify({
      level: 'error',
      msg: 'fx booking needs attention',
      alert: name,
      tenantId,
      transferId,
    }),
  );
}

/** Rule 8: FX is bought only after funds are received and checks pass. */
async function mayBuy(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
  t: TransferForFx,
): Promise<boolean> {
  return (
    t.status === 'READY_FOR_FX' &&
    t.fundsReceived &&
    (await screeningCleared(trx, tenantId, transferId))
  );
}

/** The fee and both FX margins of the quote: earned only once the transfer completes. */
async function deferredRevenue(
  trx: Transaction<unknown>,
  tenantId: string,
  quoteId: string,
): Promise<bigint> {
  const q = await quoteRevenue(trx, tenantId, quoteId);
  if (!q) throw new Error('fx: no quote for the transfer');
  return q.feeMinor + q.tenantFxRevenueMinor + q.clientFxRevenueMinor;
}

/** Step 1. Returns the trade to take to the provider, or null when there is nothing to do. */
async function start(
  deps: BookTransferFxDeps,
  ctx: TenantContext,
  transferId: string,
  rebook: boolean,
) {
  return deps.transaction(async (trx) => {
    const { tenantId } = ctx;
    const t = await transferForFx(trx, tenantId, transferId);
    if (!t) throw new Error('fx: no such transfer');
    // The trade in charge is the newest one; only a refused one, and only on a person's request,
    // is followed by another (OQ-77a). Every reference is asked for before one is made.
    let attempt = 1;
    let existing: FxTrade | null = await findTrade(trx, fxClientRef(transferId, 1));
    for (let n = 2; n <= MAX_FX_ATTEMPTS; n++) {
      const later = await findTrade(trx, fxClientRef(transferId, n));
      if (later) {
        attempt = n;
        existing = later;
      }
    }
    if (rebook && existing?.status === 'FAILED' && attempt < MAX_FX_ATTEMPTS) {
      attempt += 1;
      existing = null;
    } else if (rebook && existing?.status === 'FAILED') {
      alert('fx.rebook_refused_once', tenantId, transferId);
    }
    const clientRef = fxClientRef(transferId, attempt);
    if (existing && existing.status !== 'REQUESTED') return null;
    const cleared = await mayBuy(trx, tenantId, transferId, t);
    // A request already on file is followed up even if the transfer has moved on since.
    if (existing) return { trade: existing, mayBook: cleared };
    if (t.status !== 'READY_FOR_FX') return null;
    if (!cleared) {
      alert('fx.not_cleared', tenantId, transferId);
      return null;
    }
    const deferred = await deferredRevenue(trx, tenantId, t.quoteId);
    const trade = await requestTrade(trx, ctx, deps.trades.provider, {
      clientRef,
      // The cost expected at the quoted provider rate (10 §3).
      sell: { minor: t.totalMinor - deferred, currency: t.sendCurrency },
      buy: { minor: t.receiveMinor, currency: t.receiveCurrency },
    });
    return { trade, mayBook: true };
  });
}

/** The event that took a transfer to READY_FOR_FX. */
export async function bookTransferFx(
  deps: BookTransferFxDeps,
  event: FxBookingEvent,
): Promise<void> {
  const tenantId = event.tenant_id;
  if (!tenantId) throw new Error('fx: event without a tenant');
  const transferId = event.aggregate_id;
  const ctx: TenantContext = { tenantId, actorType: 'SYSTEM', actorId: null };

  const step = await start(deps, ctx, transferId, event.event_type === FX_REBOOK_EVENT);
  if (!step) return;

  const result = await executeTrade(deps.trades, step.trade, step.mayBook);
  if (!result) return alert('fx.trade_unresolved', tenantId, transferId);

  await deps.transaction(async (trx) => {
    const t = await transferForFx(trx, tenantId, transferId);
    if (!t) throw new Error('fx: no such transfer');
    const trade = await recordTradeResult(trx, ctx, step.trade.clientRef, result);
    if (!trade) return;
    if (trade.status === 'FAILED') return alert('fx.booking_failed', tenantId, transferId);
    // Cancelled while the trade was in flight: the platform holds the currency, nothing is owed
    // to the recipient and the customer's money stays where it is.
    if (!(await mayBuy(trx, tenantId, transferId, t))) {
      return alert('fx.booked_not_allocated', tenantId, transferId);
    }
    await allocateTrade(trx, {
      tenantId,
      transferId,
      trade,
      totalMinor: t.totalMinor,
      deferredRevenueMinor: await deferredRevenue(trx, tenantId, t.quoteId),
    });
    const moved = await advanceTransfer(trx, ctx, transferId, 'fxBooked', 'FX_BOOKED');
    if (!moved) throw new Error('fx: the transfer could not be moved');
  });
}
