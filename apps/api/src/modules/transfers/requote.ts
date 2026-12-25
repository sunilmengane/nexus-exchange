// story: C7-09, C11-04 · screens M19, M15 · 11 §3.2 (POST /customer/transfers/{id}/requote,
// /requote/accept; refund choice) · 07 §1.2, §2 · BR-TR-12, BR-QT-03 · rules 3, 5, 8, 11, 12
// What the customer can do when their money arrived after the price lock and the rate moved more
// than the tolerance (REQUOTE_REQUIRED). Their money is already in (P-01 posted), so:
//   offer   the price at today's rate for the same amount, shown on M19; nothing is stored
//   accept  a new LOCKED quote snapshot at today's rate is stored and linked, and the transfer
//           moves on (requoteAccepted -> FUNDS_RECEIVED, then screening as for any funded transfer).
//           The send amount and fee must come out exactly as before: the money paid is fixed. The
//           customer sends the receive amount they were shown; if the new one is lower by more than
//           limits.requote_tolerance_bps the answer is REQUOTE_CHANGED with the fresh figure.
//   refund  customerChoseRefund -> REFUND_PENDING. Paying the money back is the refund service's
//           (Task 5 of the fail-safe plan); until it exists the transfer waits in REFUND_PENDING
//           with the `transfer.customer_chose_refund` event written, which Ops can see.
// Only the customer's own transfer: anything else is NOT_FOUND. No answer in `transfer.decision_
// timeout_hours` is the decision timer's (transfer-timer.ts), not here.
import {
  AppError,
  convertFloor,
  rateDisplay,
  withinRequoteTolerance,
  type CurrencyCode,
  type Money,
  type TransferStatus,
} from '@nexus/core';
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import type { FxRatePort } from '../integrations';
import type { SettingsService } from '../platform-settings';
import { currentCustomerRate, prepareRequote, repriceBasis } from '../pricing';
import { advanceTransfer } from './advance';

export interface RequoteDeps {
  readonly rates: FxRatePort;
  readonly settings: Pick<SettingsService, 'get'>;
  readonly now?: () => Date;
}

type Run = <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;

interface Row {
  id: string;
  status: TransferStatus;
  quote_id: string;
  send_minor: string;
  send_currency: CurrencyCode;
  receive_minor: string;
  receive_currency: CurrencyCode;
  total_minor: string;
  pay_in_method: string;
  customer_rate: string;
}

export interface RequoteOffer {
  readonly send: { amountMinor: string; currency: string };
  readonly currentReceive: { amountMinor: string; currency: string };
  readonly currentRate: string;
  readonly newReceive: { amountMinor: string; currency: string };
  readonly newRate: string;
}

const json = (m: Money) => ({ amountMinor: m.minor.toString(), currency: m.currency });

/** The customer's own transfer, locked, and in the state these choices are for. */
async function ownRequoteRow(
  trx: Transaction<unknown>,
  ctx: TenantContext,
  id: string,
  lock: boolean,
  states: readonly TransferStatus[] = ['REQUOTE_REQUIRED'],
): Promise<Row> {
  const { rows } = await sql<Row>`
    select id, status, quote_id, send_minor::text as send_minor, send_currency,
           receive_minor::text as receive_minor, receive_currency, total_minor::text as total_minor,
           pay_in_method, customer_rate::text as customer_rate
    from transfer.transfer
    where id = ${id}::uuid and tenant_id = ${ctx.tenantId}::uuid
      and customer_id = ${ctx.customerId ?? null}::uuid
    ${lock ? sql`for update` : sql``}`.execute(trx);
  const t = rows[0];
  if (!t) throw new AppError('NOT_FOUND');
  // Fixed text: the customer is not told more about a state than they should know (rule 12).
  if (!states.includes(t.status)) {
    throw new AppError('INVALID_STATE_TRANSITION', { detail: 'there is no new rate to answer' });
  }
  return t;
}

/** POST /requote: today's price for the same amount. Nothing is changed or locked. */
export async function offerRequote(
  deps: RequoteDeps,
  ctx: TenantContext,
  id: string,
  run: Run,
): Promise<RequoteOffer> {
  if (!ctx.customerId) throw new AppError('FORBIDDEN');
  const { t, basis } = await run(async (trx) => {
    const t = await ownRequoteRow(trx, ctx, id, false);
    return { t, basis: await repriceBasis(trx, ctx.tenantId, t.quote_id) };
  });
  if (!basis) throw new AppError('RATES_UNAVAILABLE');
  const rates = await deps.rates.rates({ from: basis.from, to: basis.to });
  const newRate = currentCustomerRate(basis, rates, deps.now?.() ?? new Date());
  const send: Money = { minor: BigInt(t.send_minor), currency: t.send_currency };
  return {
    send: json(send),
    currentReceive: { amountMinor: t.receive_minor, currency: t.receive_currency },
    currentRate: rateDisplay(t.customer_rate, t.receive_currency),
    newReceive: json(convertFloor(send, newRate, t.receive_currency)),
    newRate: rateDisplay(newRate, t.receive_currency),
  };
}

/** POST /requote/accept. Rates are fetched first, outside any transaction. */
export async function acceptRequote(
  deps: RequoteDeps,
  ctx: TenantContext,
  id: string,
  expectedReceiveMinor: bigint,
  run: Run,
): Promise<void> {
  if (!ctx.customerId) throw new AppError('FORBIDDEN');
  const first = await run((trx) => ownRequoteRow(trx, ctx, id, false));
  const tolerance = (await deps.settings.get('limits.requote_tolerance_bps')) as number;
  const lock = await prepareRequote(
    { rates: deps.rates, settings: deps.settings, ...(deps.now ? { now: deps.now } : {}) },
    ctx,
    {
      amount: { minor: BigInt(first.send_minor), currency: first.send_currency },
      from: first.send_currency,
      to: first.receive_currency,
      payInMethod: first.pay_in_method,
    },
  );
  await run(async (trx) => {
    const t = await ownRequoteRow(trx, ctx, id, true);
    const { snapshot } = await lock(trx);
    // The money paid is fixed: a different fee would mean a different total.
    if (
      snapshot.total.minor !== BigInt(t.total_minor) ||
      snapshot.send.minor !== BigInt(t.send_minor)
    ) {
      throw new AppError('INVALID_STATE_TRANSITION', {
        detail: 'the price changed; choose a refund or contact support',
      });
    }
    // The customer agreed to the amount they were shown (M19). A fall beyond the tolerance since
    // then is theirs to see again; a rise is theirs to keep. Throwing rolls back the new snapshot.
    if (
      !withinRequoteTolerance(
        expectedReceiveMinor.toString(),
        snapshot.receive.minor.toString(),
        tolerance,
      )
    ) {
      throw new AppError('REQUOTE_CHANGED', {
        extra: {
          newReceiveMinor: snapshot.receive.minor.toString(),
          newReceiveCurrency: snapshot.receive.currency,
          newRate: rateDisplay(snapshot.customerRate, t.receive_currency),
        },
      });
    }
    const moved = await advanceTransfer(
      trx,
      ctx,
      id,
      'requoteAccepted',
      'FUNDS_RECEIVED',
      undefined,
      {
        requote: {
          quoteId: snapshot.id,
          receiveMinor: snapshot.receive.minor,
          customerRate: snapshot.customerRate,
        },
      },
    );
    if (!moved) throw new AppError('CONFLICT_VERSION');
  });
}

/**
 * POST /requote/refund: the customer chose their money back (07 §1.2 customerChoseRefund), after a
 * new rate or, C11-04, after paying less than the total (AWAITING_TOP_UP, BR-TR-13).
 */
export async function chooseRequoteRefund(ctx: TenantContext, id: string, run: Run): Promise<void> {
  if (!ctx.customerId) throw new AppError('FORBIDDEN');
  await run(async (trx) => {
    await ownRequoteRow(trx, ctx, id, true, ['REQUOTE_REQUIRED', 'AWAITING_TOP_UP']);
    const moved = await advanceTransfer(
      trx,
      ctx,
      id,
      'customerChoseRefund',
      'REFUND_PENDING',
      'The customer chose a refund',
    );
    if (!moved) throw new AppError('CONFLICT_VERSION');
  });
}
