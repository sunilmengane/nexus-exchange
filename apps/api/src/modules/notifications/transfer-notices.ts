// story: P12-01, C11-03, C11-04 · 17 §1-2 · 09 §6 (notify.message) · 07 §0 · BR-NT-01, BR-NT-04 ·
// rules 5, 6, 11, 12 · A customer's messages about their transfer: the event -> template mapping is
// packages/core (transferNotice), the copy is i18n (notify.transfer.*), and this records each message
// (QUEUED, committed before any provider call) and renders it. The worker sends it under the row's id
// as its reference and marks it SENT, so an event handled twice (dedupe by event id) never sends a
// second message, and a retry after a crash repeats the same reference (rule 5).
// No message names a review, a reason or a hold (rule 12); SMS carries no account numbers (17 §2).
import {
  NOTICE_CHANNELS,
  formatMoney,
  smsSenderId,
  type Money,
  type NoticeChannel,
  type TransferNoticeKind,
} from '@nexus/core';
import { t, type MessageKey } from '@nexus/i18n';
import { sql, type Transaction } from '@nexus/db';
import type { EmailMessage, SmsMessage } from '../integrations';

/** What a message may say and where it goes; the worker gathers it from its owning modules. */
export interface TransferNoticeInput {
  readonly tenantId: string;
  readonly transferId: string;
  /** The outbox event the message is for (dedupe key with channel and person). */
  readonly eventId: string;
  readonly kind: TransferNoticeKind;
  readonly brand: string;
  readonly ref: string;
  readonly total: Money;
  readonly receive: Money;
  readonly person: {
    readonly accountId: string;
    readonly email: string;
    readonly phone: string | null;
  };
  /** notify.email / notify.sms (Platform Off overrides everything, rule 10). */
  readonly channelsOn: Readonly<Record<NoticeChannel, boolean>>;
}

export type PendingNotice =
  | { readonly id: string; readonly channel: 'EMAIL'; readonly message: EmailMessage }
  | { readonly id: string; readonly channel: 'SMS'; readonly message: SmsMessage };

const key = (kind: TransferNoticeKind, part: 'subject' | 'email' | 'sms') =>
  `notify.transfer.${kind}.${part}` as MessageKey;

/** The copy of one notice (exported for the rule 12 copy check). */
export function renderTransferNotice(
  kind: TransferNoticeKind,
  channel: NoticeChannel,
  values: { brand: string; ref: string; total: Money; receive: Money },
): { subject: string; text: string } {
  const vars = {
    brand: values.brand,
    ref: values.ref,
    total: formatMoney(values.total),
    receive: formatMoney(values.receive),
  };
  return {
    subject: t(key(kind, 'subject'), vars),
    text: t(key(kind, channel === 'EMAIL' ? 'email' : 'sms'), vars),
  };
}

/** How long a run holds the messages it claimed before another run may take them over (rule 6:
 *  well past a send call, within the 240 s job budget plus margin). */
export const NOTICE_CLAIM_SECONDS = 300;

/**
 * Records the messages of one event (once per channel and person), then claims those not sent yet
 * (QUEUED, or SENDING whose claim ran out) and returns them rendered, for the worker to send outside
 * this transaction. A second run that overlaps finds them claimed and sends nothing (rules 5, 6).
 */
export async function queueTransferNotices(
  trx: Transaction<unknown>,
  input: TransferNoticeInput,
): Promise<PendingNotice[]> {
  const { person } = input;
  const channels = NOTICE_CHANNELS[input.kind].filter(
    (c) => input.channelsOn[c] && (c === 'EMAIL' || person.phone !== null),
  );
  for (const channel of channels) {
    await sql`
      insert into notify.message (tenant_id, recipient_user_id, event_key, channel, source_event_id,
        aggregate_id)
      values (${input.tenantId}::uuid, ${person.accountId}::uuid, ${`transfer.${input.kind}`},
        ${channel}, ${input.eventId}::uuid, ${input.transferId})
      on conflict (source_event_id, channel, recipient_user_id) do nothing`.execute(trx);
  }
  const { rows } = await sql<{ id: string; channel: NoticeChannel }>`
    update notify.message
    set status = 'SENDING', claimed_until = now() + make_interval(secs => ${NOTICE_CLAIM_SECONDS})
    where tenant_id = ${input.tenantId}::uuid and source_event_id = ${input.eventId}::uuid
      and recipient_user_id = ${person.accountId}::uuid
      and (status = 'QUEUED' or (status = 'SENDING' and claimed_until < now()))
    returning id, channel`.execute(trx);
  rows.sort((a, b) => a.channel.localeCompare(b.channel));
  return rows.map(({ id, channel }): PendingNotice => {
    const copy = renderTransferNotice(input.kind, channel, input);
    const reference = `notify-${id}`;
    return channel === 'EMAIL'
      ? {
          id,
          channel,
          message: {
            to: person.email,
            fromName: input.brand,
            subject: copy.subject,
            text: copy.text,
            tag: `transfer.${input.kind}`,
            reference,
          },
        }
      : {
          id,
          channel,
          message: {
            to: person.phone ?? '',
            text: copy.text,
            senderId: smsSenderId(input.brand),
            reference,
          },
        };
  });
}

/** The provider took the message. */
export async function markNoticeSent(
  trx: Transaction<unknown>,
  id: string,
  providerRef: string,
): Promise<void> {
  await sql`update notify.message set status = 'SENT', provider_ref = ${providerRef},
              sent_at = now(), attempts = attempts + 1, error = null, claimed_until = null
            where id = ${id}::uuid and status = 'SENDING'`.execute(trx);
}

/**
 * The call failed: the row goes back to QUEUED for the retry, with the error class only (rule 11),
 * or ends FAILED on the last attempt the queue allows (`maxAttempts`, the drain's MAX_READS), when
 * the event is dead-lettered with an alert. Returns whether it ended FAILED.
 */
export async function markNoticeFailed(
  trx: Transaction<unknown>,
  id: string,
  error: string,
  maxAttempts: number,
): Promise<boolean> {
  const { rows } = await sql<{ status: string }>`
    update notify.message
    set attempts = attempts + 1, error = ${error.slice(0, 200)}, claimed_until = null,
        status = case when attempts + 1 >= ${maxAttempts} then 'FAILED' else 'QUEUED' end
    where id = ${id}::uuid and status = 'SENDING'
    returning status`.execute(trx);
  return rows[0]?.status === 'FAILED';
}
