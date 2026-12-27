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
import { randomUUID } from 'node:crypto';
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

/** A claimed message: `token` is this run's claim, needed to mark it sent or failed. */
export type PendingNotice =
  | {
      readonly id: string;
      readonly token: string;
      readonly channel: 'EMAIL';
      readonly message: EmailMessage;
    }
  | {
      readonly id: string;
      readonly token: string;
      readonly channel: 'SMS';
      readonly message: SmsMessage;
    };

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

/** How long a run holds the messages it claimed before another run may take them over (rule 6).
 *  Shorter than the queue's visibility timeout (120 s), so when the event comes back the claim of a
 *  run that crashed has run out; a send call times out well inside it. */
export const NOTICE_CLAIM_SECONDS = 100;

/** One event's message to one person, already rendered per channel (any notice kind). */
export interface NoticeInput {
  readonly tenantId: string;
  /** The outbox event the message is for (dedupe key with channel and person). */
  readonly eventId: string;
  readonly aggregateId: string;
  /** The template, e.g. transfer.paymentReceived (notify.message.event_key). */
  readonly eventKey: string;
  readonly brand: string;
  readonly person: TransferNoticeInput['person'];
  /** The channels to use (settings and a phone number already checked). */
  readonly channels: readonly NoticeChannel[];
  readonly render: (channel: NoticeChannel) => { subject: string; text: string };
}

/**
 * Records the messages of one event (once per channel and person), then claims those not sent yet
 * (QUEUED, or SENDING whose claim ran out) under a fresh token and returns them rendered, for the
 * worker to send outside this transaction. `claimedElsewhere` says some message of this event and
 * person is still open under another run's live claim: the event is not done, so the worker fails
 * the run and the queue brings the event back (rules 5, 6).
 */
export async function queueNotices(
  trx: Transaction<unknown>,
  input: NoticeInput,
): Promise<{ pending: PendingNotice[]; claimedElsewhere: boolean }> {
  const { person } = input;
  for (const channel of input.channels) {
    await sql`
      insert into notify.message (tenant_id, recipient_user_id, event_key, channel, source_event_id,
        aggregate_id)
      values (${input.tenantId}::uuid, ${person.accountId}::uuid, ${input.eventKey},
        ${channel}, ${input.eventId}::uuid, ${input.aggregateId})
      on conflict (source_event_id, channel, recipient_user_id) do nothing`.execute(trx);
  }
  const token = randomUUID();
  const { rows } = await sql<{ id: string; channel: NoticeChannel }>`
    update notify.message
    set status = 'SENDING', claim_token = ${token}::uuid,
        claimed_until = now() + make_interval(secs => ${NOTICE_CLAIM_SECONDS})
    where tenant_id = ${input.tenantId}::uuid and source_event_id = ${input.eventId}::uuid
      and recipient_user_id = ${person.accountId}::uuid
      and (status = 'QUEUED' or (status = 'SENDING' and claimed_until < now()))
    returning id, channel`.execute(trx);
  rows.sort((a, b) => a.channel.localeCompare(b.channel));
  const open = await sql`
    select 1 from notify.message
    where tenant_id = ${input.tenantId}::uuid and source_event_id = ${input.eventId}::uuid
      and recipient_user_id = ${person.accountId}::uuid and status in ('QUEUED', 'SENDING')
      and claim_token is distinct from ${token}::uuid
    limit 1`.execute(trx);
  const pending = rows.map(({ id, channel }): PendingNotice => {
    const copy = input.render(channel);
    const reference = `notify-${id}`;
    return channel === 'EMAIL'
      ? {
          id,
          token,
          channel,
          message: {
            to: person.email,
            fromName: input.brand,
            subject: copy.subject,
            text: copy.text,
            tag: input.eventKey,
            reference,
          },
        }
      : {
          id,
          token,
          channel,
          message: {
            to: person.phone ?? '',
            text: copy.text,
            senderId: smsSenderId(input.brand),
            reference,
          },
        };
  });
  return { pending, claimedElsewhere: open.rows.length > 0 };
}

/** A transfer's messages (17 §1): the channels of its kind that are on and reachable. */
export function queueTransferNotices(
  trx: Transaction<unknown>,
  input: TransferNoticeInput,
): Promise<{ pending: PendingNotice[]; claimedElsewhere: boolean }> {
  const { person } = input;
  return queueNotices(trx, {
    tenantId: input.tenantId,
    eventId: input.eventId,
    aggregateId: input.transferId,
    eventKey: `transfer.${input.kind}`,
    brand: input.brand,
    person,
    channels: NOTICE_CHANNELS[input.kind].filter(
      (c) => input.channelsOn[c] && (c === 'EMAIL' || person.phone !== null),
    ),
    render: (channel) => renderTransferNotice(input.kind, channel, input),
  });
}

/** The provider took the message. Only the run holding the claim marks it; false when it no longer
 *  does (its call overran the claim and another run took over). */
export async function markNoticeSent(
  trx: Transaction<unknown>,
  notice: Pick<PendingNotice, 'id' | 'token'>,
  providerRef: string,
): Promise<boolean> {
  const { rows } = await sql`
    update notify.message set status = 'SENT', provider_ref = ${providerRef}, sent_at = now(),
      attempts = attempts + 1, error = null, claimed_until = null, claim_token = null
    where id = ${notice.id}::uuid and status = 'SENDING' and claim_token = ${notice.token}::uuid
    returning id`.execute(trx);
  return rows.length > 0;
}

/**
 * The call failed: the row goes back to QUEUED for the retry, with the error class only (rule 11),
 * or ends FAILED on the last attempt the queue allows (`maxAttempts`, the drain's MAX_READS), when
 * the event is dead-lettered with an alert. Only the run holding the claim marks it. Returns whether
 * it ended FAILED.
 */
export async function markNoticeFailed(
  trx: Transaction<unknown>,
  notice: Pick<PendingNotice, 'id' | 'token'>,
  error: string,
  maxAttempts: number,
): Promise<boolean> {
  const { rows } = await sql<{ status: string }>`
    update notify.message
    set attempts = attempts + 1, error = ${error.slice(0, 200)}, claimed_until = null,
        claim_token = null,
        status = case when attempts + 1 >= ${maxAttempts} then 'FAILED' else 'QUEUED' end
    where id = ${notice.id}::uuid and status = 'SENDING' and claim_token = ${notice.token}::uuid
    returning status`.execute(trx);
  return rows[0]?.status === 'FAILED';
}

/**
 * The event was dead-lettered (read too often, rule 6): every message of it not sent yet ends FAILED,
 * whatever run held it. Returns their ids, for the alert.
 */
export async function failUnsentNotices(
  trx: Transaction<unknown>,
  tenantId: string,
  eventId: string,
): Promise<string[]> {
  const { rows } = await sql<{ id: string }>`
    update notify.message
    set status = 'FAILED', error = 'DEAD_LETTERED', claimed_until = null, claim_token = null
    where tenant_id = ${tenantId}::uuid and source_event_id = ${eventId}::uuid
      and status in ('QUEUED', 'SENDING')
    returning id`.execute(trx);
  return rows.map((r) => r.id);
}
