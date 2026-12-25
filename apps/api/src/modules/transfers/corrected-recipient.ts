// story: P4-04 · BR-TR-25 · 07 §1.2 (recipientCorrected: "re-screen") · rules 3, 12, 13 · When a
// transfer's pinned recipient came from a correction, and whether that recipient's own screening
// holds the payout. The transfers module reads its own history; the compliance module says what the
// check found. Workers run as app_platform: the tenant filter matters.
import { sql, type Transaction } from '@nexus/db';
import { screeningDecidable } from '../compliance';

/** The corrected recipient version a payout needs a cleared check for, and since when. */
export interface CorrectedRecipient {
  readonly recipientVersionId: string;
  readonly since: Date;
}

/**
 * The pinned recipient version if the customer corrected the recipient (the newest recipientCorrected
 * move), else undefined: the transfer's own screening then covers its recipient.
 */
export async function correctedRecipient(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
): Promise<CorrectedRecipient | undefined> {
  const { rows } = await sql<{ version_id: string; at: Date }>`
    select t.recipient_version_id as version_id, h.at
    from transfer.transfer t
    join lateral (
      select at from transfer.transfer_status_history
      where transfer_id = t.id and tenant_id = t.tenant_id and event = 'recipientCorrected'
      order by id desc limit 1
    ) h on true
    where t.id = ${transferId}::uuid and t.tenant_id = ${tenantId}::uuid`.execute(trx);
  const r = rows[0];
  return r ? { recipientVersionId: r.version_id, since: r.at } : undefined;
}

/**
 * Whether a person could release a hold of this transfer now: a screening hold (ON_HOLD), or a
 * corrected recipient that screened as a match while the transfer waits at FX_BOOKED (BR-TR-25).
 */
export async function holdDecidable(
  trx: Transaction<unknown>,
  tenantId: string,
  transferId: string,
  status: string,
): Promise<boolean> {
  if (status === 'ON_HOLD') return screeningDecidable(trx, tenantId, transferId);
  if (status !== 'FX_BOOKED') return false;
  const corrected = await correctedRecipient(trx, tenantId, transferId);
  return corrected !== undefined && screeningDecidable(trx, tenantId, transferId, corrected);
}
