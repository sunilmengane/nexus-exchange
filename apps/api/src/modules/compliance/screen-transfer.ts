// story: P8-01 · 07 §0, §1.2 · BR-TR-20 · rules 3, 4, 6, 12, 13
// Screens a funded transfer's sender and recipient, in the three steps of 07 §0:
//   1. one transaction: FUNDS_RECEIVED -> SCREENING (the recorded intent), committed;
//   2. the provider calls, outside any transaction, with a reference derived from the transfer;
//   3. one transaction: the result row, and READY_FOR_FX or ON_HOLD.
// It fails closed: only two clear answers release the transfer. A missing name, a provider error or
// an answer we do not know throws, so the transfer stays SCREENING and the message is retried (then
// dead-lettered with an alert). A re-run finds SCREENING and screens again with the same reference
// (a read-only question); once the transfer has moved on, nothing happens.
import { sql, type TenantContext, type Transaction } from '@nexus/db';
import type { TenantKeys } from '../../security';
import { customerScreeningSubject } from '../customers';
import type { ScreeningPort } from '../integrations';
import { recipientScreeningSubject } from '../recipients';
import { advanceTransfer, transferForScreening } from '../transfers';

export interface ScreeningEvent {
  readonly tenant_id: string | null;
  readonly aggregate_id: string;
}

export interface ScreenTransferDeps {
  readonly screening: ScreeningPort;
  readonly keys: (trx: Transaction<unknown>, tenantId: string) => Promise<TenantKeys>;
  /** Runs `fn` in one transaction of its own. */
  readonly transaction: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>;
}

/** Step 1. Returns what to screen, or null when the transfer is past screening. */
async function start(deps: ScreenTransferDeps, ctx: TenantContext, transferId: string) {
  return deps.transaction(async (trx) => {
    const t = await transferForScreening(trx, ctx.tenantId, transferId);
    if (!t) throw new Error('screening: no such transfer');
    if (t.status === 'FUNDS_RECEIVED') {
      await advanceTransfer(trx, ctx, transferId, 'startScreening', 'SCREENING');
    } else if (t.status !== 'SCREENING') {
      return null;
    }
    const keys = await deps.keys(trx, ctx.tenantId);
    const sender = await customerScreeningSubject(trx, keys, ctx.tenantId, t.customerId);
    const recipient = await recipientScreeningSubject(
      trx,
      keys,
      ctx.tenantId,
      t.recipientVersionId,
    );
    if (!sender || !recipient) throw new Error('screening: a party has no name to screen');
    return [
      { ref: `${transferId}:SENDER`, ...sender },
      { ref: `${transferId}:RECIPIENT`, ...recipient },
    ];
  });
}

/** The event that took a transfer to FUNDS_RECEIVED. */
export async function screenTransfer(
  deps: ScreenTransferDeps,
  event: ScreeningEvent,
): Promise<void> {
  const tenantId = event.tenant_id;
  if (!tenantId) throw new Error('screening: event without a tenant');
  const transferId = event.aggregate_id;
  const ctx: TenantContext = { tenantId, actorType: 'SYSTEM', actorId: null };

  const subjects = await start(deps, ctx, transferId);
  if (!subjects) return;

  let held = false;
  for (const subject of subjects) {
    const { outcome } = await deps.screening.screenPerson(subject);
    if (outcome === 'POTENTIAL_MATCH') held = true;
    else if (outcome !== 'CLEAR') throw new Error('screening: unknown outcome');
  }

  await deps.transaction(async (trx) => {
    const t = await transferForScreening(trx, tenantId, transferId);
    if (t?.status !== 'SCREENING') return;
    await sql`insert into compliance.transfer_check (tenant_id, transfer_id, outcome)
      values (${tenantId}, ${transferId}, ${held ? 'POTENTIAL_MATCH' : 'CLEAR'})`.execute(trx);
    const moved = held
      ? await advanceTransfer(trx, ctx, transferId, 'screeningHit', 'ON_HOLD')
      : await advanceTransfer(trx, ctx, transferId, 'screeningClear', 'READY_FOR_FX');
    if (!moved) throw new Error('screening: the transfer could not be moved');
  });
}
