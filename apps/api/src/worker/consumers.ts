// story: P22-03-T2, C8-02 · The consumer registry: every queue consumer the worker runs. Each
// consumer is added with the story that needs it, together with its jobs.event_route rows
// (migration).
import {
  TRANSFER_NOTICE_EVENTS,
  londonDate,
  transferNotice,
  type CurrencyCode,
  type NoticeChannel,
} from '@nexus/core';
import { sql, type Kysely, type Transaction } from '@nexus/db';
import { withPlatform } from '@nexus/db/platform';
import { randomUUID } from 'node:crypto';
import {
  PROVIDER_EVENT_RECEIVED,
  cardPort,
  documentPorts,
  kycPort,
  MOCK_KYC_PROVIDER,
  type DocumentPorts,
  type KycPort,
  messagingPorts,
  type MessagingPorts,
  fxRatePort,
  fxTradePort,
  payoutPort,
  refundToSourcePort,
  screeningPort,
  type CardPort,
  type FxRatePort,
  type FxTradePort,
  type PayoutPort,
  type RefundToSourcePort,
  type ScreeningPort,
} from '../modules/integrations';
import {
  bookTransferFx,
  REFUND_START_EVENTS,
  confirmPayout,
  executeRefund,
  handlePaymentEvent,
  onRefundApproval,
  applyRefundCallback,
  applyPayoutNotFound,
  applyUnmatchedRefundCallback,
  pollRefund,
  refundUnmatched,
  startRefundFromEvent,
  onTransferTimer,
  payOutTransfer,
  scheduleTransferTimers,
  transferLockEnds,
  screenTransfer,
  SCREENING_EVENTS,
  type PayOutDeps,
  type PayoutPollRef,
  type RefundJobDeps,
  transferNoticeFacts,
} from '../modules/transfers';
import {
  PASSWORD_RESET_REQUESTED,
  accountContactForMessage,
  deriveKey,
  resetLinkEmail,
} from '../modules/identity';
import { enabledCorridorIds, tenantBrandName } from '../modules/tenancy';
import { corridorSourceCountries } from '../modules/pricing';
import {
  failUnsentNotices,
  kycNotice,
  markNoticeFailed,
  markNoticeSent,
  queueKycNotice,
  queueTransferNotices,
  type PendingNotice,
} from '../modules/notifications';
import { customerAccountId } from '../modules/customers';
import {
  envKeyProvider,
  personIdentityHasher,
  tenantKeyring,
  type PersonIdentityHasher,
  type TenantKeyring,
} from '../security';
import { onTimer, TIMER_EVENT } from '../modules/jobs';
import {
  CARD_CHECK_EVENT,
  CARD_STARTED_EVENT,
  checkUnconfirmedCardPayment,
  type CardCheckDeps,
  processCardProviderEvent,
  scheduleCardCheck,
} from '../modules/payments';
import {
  createApprovalService,
  readSetting,
  type SettingsService,
} from '../modules/platform-settings';
import { onTopUpPaymentEvent } from '../modules/wallet';
import {
  KYC_DECISION_EVENTS,
  copyApplicantDocuments,
  decideAutomatically,
  decisionInput,
  onKycEvent,
  queueKycDecision,
  lockApplicant,
  routeSubmittedToReview,
  type KycDecide,
} from '../modules/kyc';
import { MAX_READS, type Consumer, type HandleConsumer, type RunConsumer } from './drain';

/**
 * A card payment funds (or releases) its transfer. A capture after the quote lock is priced from
 * fresh rates first (BR-TR-12), which is a provider call, so this owns its transactions.
 */
export function paymentConsumer(deps: { rates: () => FxRatePort; now?: () => Date }): RunConsumer {
  return {
    name: 'transfer.on-payment',
    queue: 'q_transfer_steps',
    eventTypes: ['payment.captured', 'payment.failed'],
    run: (event, db) =>
      handlePaymentEvent(
        {
          rates: deps.rates(),
          transaction: (fn) => withPlatform(db, { actorType: 'SYSTEM', actorId: null }, fn),
          ...(deps.now ? { now: deps.now } : {}),
        },
        event,
      ),
  };
}

/**
 * EC-PI-08: a started card payment gets a delayed status check, set `payments.card_unconfirmed_minutes`
 * after it started (rule 6: a delayed message, not a timer in memory).
 */
export function cardCheckSchedulerConsumer(): HandleConsumer {
  return {
    name: 'payment.schedule-card-check',
    queue: 'q_payment_events',
    eventTypes: [CARD_STARTED_EVENT],
    handle: async (event, trx) => {
      if (!event.tenant_id) return;
      const minutes = await readSetting(trx, 'payments.card_unconfirmed_minutes');
      await scheduleCardCheck(
        trx,
        { tenantId: event.tenant_id, intentId: event.aggregate_id, delaySeconds: minutes * 60 },
        () => new Date(event.created_at),
      );
    },
  };
}

/** A due check: the acquirer is asked about the payment by our reference (never assumed). */
export function cardCheckConsumer(deps: {
  card: () => CardPort;
  now?: () => Date;
  /** Test seam: where the price lock end comes from (default: the transfer's quote). */
  lockEnds?: CardCheckDeps['lockEnds'];
}): RunConsumer {
  return {
    name: 'payment.card-check',
    queue: 'q_payment_events',
    eventTypes: [CARD_CHECK_EVENT],
    run: (event, db) =>
      checkUnconfirmedCardPayment(
        {
          card: deps.card(),
          transaction: (fn) => withPlatform(db, { actorType: 'SYSTEM', actorId: null }, fn),
          lockEnds: deps.lockEnds ?? transferLockEnds,
          maxHours: (trx) => readSetting(trx, 'payments.card_unconfirmed_max_hours'),
          ...(deps.now ? { now: deps.now } : {}),
        },
        event,
      ),
  };
}

/** A verified card acquirer webhook, stored once by the intake, is applied to its payment (BR-PI-05). */
export function cardWebhookConsumer(deps: { card: () => CardPort }): RunConsumer {
  return {
    name: 'payment.card-webhook',
    queue: 'q_payment_events',
    eventTypes: [PROVIDER_EVENT_RECEIVED],
    run: (event, db) =>
      processCardProviderEvent(
        {
          provider: deps.card().provider,
          transaction: (fn) => withPlatform(db, { actorType: 'SYSTEM', actorId: null }, fn),
        },
        event,
      ),
  };
}

/**
 * P9-01: a verified ID provider webhook, stored once by the intake, is applied to its applicant
 * (onKycEvent, one transaction), then the provider's images are copied into our documents. A failed
 * copy fails the run, so the message comes back and only what is missing is copied.
 */
export function kycWebhookConsumer(deps: {
  /** The provider whose events these are (known before any adapter is built). */
  provider: string;
  kyc: () => KycPort;
  documents: () => DocumentPorts;
  decide?: KycDecide;
}): RunConsumer {
  return {
    name: 'kyc.webhook',
    queue: 'q_payment_events',
    eventTypes: [PROVIDER_EVENT_RECEIVED],
    run: async (event, db) => {
      if (event.payload['provider'] !== deps.provider) return;
      const kyc = deps.kyc();
      const transaction = <T>(fn: (trx: Transaction<unknown>) => Promise<T>) =>
        withPlatform(db, { actorType: 'SYSTEM', actorId: null }, fn);
      const { copy } = await onKycEvent(
        { provider: kyc.provider, transaction, ...(deps.decide ? { decide: deps.decide } : {}) },
        event,
      );
      if (!copy) return;
      const { storage, scan } = deps.documents();
      await copyApplicantDocuments({ kyc, storage, scan, transaction }, copy);
    },
  };
}

/**
 * C3-01: a submitted applicant with its provider result is decided (BR-KYC-06/07/09). The person is
 * screened between two transactions (07 §0, our reference KYC-{applicantId}); a screening that
 * cannot be made fails the run, so the message comes back (never read as CLEAR).
 */
export function kycDecisionConsumer(deps: {
  kyc: () => KycPort;
  screening: () => ScreeningPort;
  keyring: () => TenantKeyring;
  hasher: () => PersonIdentityHasher;
}): RunConsumer {
  return {
    name: 'kyc.decide',
    queue: 'q_payment_events',
    eventTypes: KYC_DECISION_EVENTS,
    run: async (event, db) => {
      const tenantId = event.tenant_id;
      if (!tenantId) return;
      const tx = <T>(fn: (trx: Transaction<unknown>) => Promise<T>) =>
        withPlatform(db, { actorType: 'SYSTEM', actorId: null }, fn);
      // C3-02, C3-04 (OQ-224): an upgrade, or an answer with a document, goes back to a person.
      const toPerson = await tx((trx) =>
        routeSubmittedToReview(
          trx,
          { tenantId, actorType: 'SYSTEM', actorId: null },
          event.aggregate_id,
        ),
      );
      if (toPerson) return;
      const input = await tx(async (trx) =>
        decisionInput(trx, await deps.keyring().forTenant(trx, tenantId), event.aggregate_id),
      );
      if (!input) return;
      const { outcome } = await deps.screening().screenPerson({
        ref: `KYC-${input.applicantId}`,
        name: input.name,
        country: input.country,
      });
      if (outcome !== 'CLEAR' && outcome !== 'POTENTIAL_MATCH') {
        throw new Error('screening: unknown outcome');
      }
      const idDocument = input.providerApplicantId
        ? await deps.kyc().getIdDocument(input.providerApplicantId)
        : null;
      await tx(async (trx) =>
        decideAutomatically(
          trx,
          { tenantId, actorType: 'SYSTEM', actorId: null },
          input.applicantId,
          {
            screening: outcome,
            idDocument,
            keys: await deps.keyring().forTenant(trx, tenantId),
            hasher: deps.hasher(),
            // BR-KYC-08 again at decision: the countries this tenant sends from today.
            sendingCountries: await corridorSourceCountries(
              trx,
              await enabledCorridorIds(trx, tenantId),
            ),
            today: londonDate(new Date()),
          },
        ),
      );
    },
  };
}

/** A funded transfer is screened, then cleared for FX or held (07 §1.2). */
export function screeningConsumer(deps: {
  screening: () => ScreeningPort;
  keyring: () => TenantKeyring;
}): RunConsumer {
  return {
    name: 'compliance.screen-transfer',
    queue: 'q_transfer_steps',
    eventTypes: SCREENING_EVENTS,
    run: (event, db) =>
      screenTransfer(
        {
          screening: deps.screening(),
          keys: (trx, tenantId) => deps.keyring().forTenant(trx, tenantId),
          transaction: (fn) => withPlatform(db, { actorType: 'SYSTEM', actorId: null }, fn),
        },
        event,
      ),
  };
}

/** A cleared transfer's currency is bought and it moves to FX_BOOKED (10 §3 P-03). */
export function fxBookingConsumer(deps: { trades: () => FxTradePort }): RunConsumer {
  return {
    name: 'fx.book',
    queue: 'q_transfer_steps',
    // Every way into READY_FOR_FX (07 §1.2).
    eventTypes: [
      'transfer.screening_clear',
      'transfer.release',
      'transfer.unfreeze',
      'transfer.fx_rebook_requested',
    ],
    run: (event, db) =>
      bookTransferFx(
        {
          trades: deps.trades(),
          transaction: (fn) => withPlatform(db, { actorType: 'SYSTEM', actorId: null }, fn),
        },
        event,
      ),
  };
}

/** A transfer's own events set its timers (07 §1.3, P4-03). */
export function timerSchedulingConsumer(): HandleConsumer {
  return {
    name: 'transfer.schedule-timers',
    queue: 'q_transfer_steps',
    eventTypes: [
      'transfer.create',
      'transfer.funds_settled',
      'transfer.wallet_debited',
      'transfer.requote_accepted',
      'transfer.funds_short',
    ],
    handle: (event, trx) => scheduleTransferTimers(trx, event, readSetting),
  };
}

/** A due timer: the transfer is re-read and moves only if it is still in the state it was set for. */
export function timerConsumer(): HandleConsumer {
  return {
    name: 'transfer.timer',
    queue: 'q_transfer_steps',
    eventTypes: [TIMER_EVENT],
    handle: (event, trx) => onTimer(trx, event, onTransferTimer),
  };
}

/** A status check is a delayed message (rule 6): P4-03 timers will replace this. */
export async function schedulePayoutPoll(
  trx: Transaction<unknown>,
  { tenantId, transferId, attemptId, poll, kind, seen }: PayoutPollRef,
  delaySeconds: number,
): Promise<void> {
  const message = {
    event_id: randomUUID(),
    event_type: 'payout.poll',
    tenant_id: tenantId,
    aggregate_type: 'transfer',
    aggregate_id: transferId,
    payload: { attemptId, poll, ...(kind ? { kind } : {}), ...(seen ? { seen } : {}) },
    created_at: new Date().toISOString(),
  };
  await sql`select pgmq.send('q_payout_poll', ${JSON.stringify(message)}::jsonb,
    ${delaySeconds}::integer)`.execute(trx);
}

interface PayoutConsumerDeps {
  payouts: () => PayoutPort;
  keyring: () => TenantKeyring;
  /** Screens a recipient the customer corrected a failed payout to (BR-TR-25). */
  screening?: () => ScreeningPort;
  /** Test seam. */
  now?: () => number;
}

const payOutDeps = (deps: PayoutConsumerDeps, db: Kysely<unknown>): PayOutDeps => ({
  payouts: deps.payouts(),
  keys: (trx, tenantId) => deps.keyring().forTenant(trx, tenantId),
  schedulePoll: schedulePayoutPoll,
  callTimeoutSeconds: (trx) => readSetting(trx, 'payout.call_timeout_seconds'),
  lateWatchHours: (trx) => readSetting(trx, 'payout.late_watch_hours'),
  transaction: (fn) => withPlatform(db, { actorType: 'SYSTEM', actorId: null }, fn),
  // Lazy: the port is built only when a corrected recipient is screened again.
  ...(deps.screening ? { screening: deps.screening } : {}),
  ...(deps.now ? { now: deps.now } : {}),
});

/**
 * A transfer whose currency is bought is paid to the recipient (10 §3 P-05, P-06): the first time,
 * and again only when the state machine moved it back to FX_BOOKED (a corrected recipient, a
 * partner that has no such payout, liquidity restored) or Ops asked for a retry (BR-TR-25).
 */
export const PAYOUT_START_EVENTS = [
  'transfer.fx_booked',
  'transfer.recipient_corrected',
  'transfer.partner_says_not_found',
  'transfer.liquidity_restored',
  'transfer.payout_retry_requested',
] as const;

export function payoutConsumer(deps: PayoutConsumerDeps): RunConsumer {
  return {
    name: 'payout.submit',
    queue: 'q_transfer_steps',
    eventTypes: PAYOUT_START_EVENTS,
    run: (event, db) => payOutTransfer(payOutDeps(deps, db), event),
  };
}

/**
 * The second person approved a "the partner has no such payout" request (Review-4, BR-TR-24): the
 * partner is asked once more by our reference, and only a clear "not found" lets a new attempt go.
 */
export function payoutNotFoundConsumer(deps: PayoutConsumerDeps): RunConsumer {
  return {
    name: 'payout.not-found',
    queue: 'q_transfer_steps',
    eventTypes: ['approval.approved'],
    run: (event, db) =>
      applyPayoutNotFound(
        {
          payouts: deps.payouts(),
          // Only get, markApplied and lapse are used here; a request is never made by the job.
          approvals: createApprovalService({
            settings: {
              get: () => Promise.reject(new Error('not used by the payout job')),
            } as unknown as SettingsService,
          }),
          transaction: (fn) => withPlatform(db, { actorType: 'SYSTEM', actorId: null }, fn),
          schedulePoll: schedulePayoutPoll,
          callTimeoutSeconds: (trx) => readSetting(trx, 'payout.call_timeout_seconds'),
          ...(deps.now ? { now: () => new Date(deps.now?.() ?? Date.now()) } : {}),
        },
        event,
      ),
  };
}

/** Asks the partner about a payout that is not finished (BR-TR-24). */
export function payoutPollConsumer(deps: PayoutConsumerDeps): RunConsumer {
  return {
    name: 'payout.poll',
    queue: 'q_payout_poll',
    eventTypes: ['payout.poll'],
    run: (event, db) => confirmPayout(payOutDeps(deps, db), event),
  };
}

/** A refund's status check is a delayed message too (rule 6, rule 7: asked about, never repeated). */
export async function scheduleRefundPoll(
  trx: Transaction<unknown>,
  { tenantId, refundId }: { tenantId: string; refundId: string },
  delaySeconds: number,
): Promise<void> {
  const message = {
    event_id: randomUUID(),
    event_type: 'refund.poll',
    tenant_id: tenantId,
    aggregate_type: 'refund',
    aggregate_id: refundId,
    payload: {},
    created_at: new Date().toISOString(),
  };
  await sql`select pgmq.send('q_transfer_steps', ${JSON.stringify(message)}::jsonb,
    ${delaySeconds}::integer)`.execute(trx);
}

/** A transfer the machine put into REFUND_PENDING gets its refund (customer's choice, timer, rejection). */
export function refundStartConsumer(): HandleConsumer {
  return {
    name: 'refund.start',
    queue: 'q_transfer_steps',
    eventTypes: REFUND_START_EVENTS,
    handle: async (event, trx) =>
      startRefundFromEvent(trx, event, {
        thresholdGbpMinor: (await readSetting(trx, 'refund.maker_checker_threshold_gbp')).minor,
      }),
  };
}

/** The second person decided a refund's approval request (BR-RF-08): the refund goes on or is closed. */
export function refundApprovalConsumer(): HandleConsumer {
  return {
    name: 'refund.on-approval',
    queue: 'q_transfer_steps',
    eventTypes: [
      'approval.approved',
      'approval.rejected',
      'approval.expired',
      'approval.withdrawn',
    ],
    handle: (event, trx) => onRefundApproval(trx, event),
  };
}

interface RefundConsumerDeps {
  card: () => CardPort;
  bank: () => RefundToSourcePort;
  rates: () => FxRatePort;
  now?: () => Date;
}

const refundJobDeps = (deps: RefundConsumerDeps, db: Kysely<unknown>): RefundJobDeps => ({
  ports: { card: deps.card(), bank: deps.bank() },
  rates: deps.rates(),
  // Only get and markApplied are used here; a request is never made by the job.
  approvals: createApprovalService({
    settings: {
      get: () => Promise.reject(new Error('not used by the refund job')),
    } as unknown as SettingsService,
  }),
  transaction: (fn) => withPlatform(db, { actorType: 'SYSTEM', actorId: null }, fn),
  schedulePoll: scheduleRefundPoll,
  refundFee: (trx) => readSetting(trx, 'refund.fee_refund_after_fx'),
  ...(deps.now ? { now: deps.now } : {}),
});

/** An APPROVED refund is posted and paid back; a delayed check asks about an unanswered one. */
export function refundExecuteConsumer(deps: RefundConsumerDeps): RunConsumer {
  return {
    name: 'refund.execute',
    queue: 'q_transfer_steps',
    eventTypes: ['refund.approved', 'refund.poll'],
    // Only refund.poll asks the provider; a redelivered refund.approved never does.
    run: (event, db) =>
      event.event_type === 'refund.poll'
        ? pollRefund(refundJobDeps(deps, db), event)
        : executeRefund(refundJobDeps(deps, db), event),
  };
}

/**
 * Card money that funds no transfer is refunded to the payer once its holding period is over
 * (P6-02, P-12): the scheduled message sends the refund, a poll message asks the acquirer about it.
 */
export function unmatchedRefundConsumer(deps: { card: () => CardPort }): RunConsumer {
  return {
    name: 'transfer.unmatched-refund',
    queue: 'q_transfer_steps',
    eventTypes: ['unmatched.refund'],
    run: (event, db) =>
      refundUnmatched(
        {
          card: deps.card(),
          transaction: (fn) => withPlatform(db, { actorType: 'SYSTEM', actorId: null }, fn),
        },
        event,
      ),
  };
}

/** The acquirer says a refund (our reference RF-...) is paid: it is settled once (Review-1). */
export function refundCallbackConsumer(deps: RefundConsumerDeps): RunConsumer {
  return {
    name: 'refund.card-callback',
    queue: 'q_payment_events',
    eventTypes: [PROVIDER_EVENT_RECEIVED],
    run: async (event, db) => {
      const provider = deps.card().provider;
      const job = refundJobDeps(deps, db);
      // One transaction: the event is marked processed together with the settlement, so a crash
      // between the two can neither lose the callback nor settle twice.
      await job.transaction(async (trx) => {
        const { rows } = await sql<{ payload: Record<string, unknown>; processed_at: Date | null }>`
          select payload, processed_at from integration.provider_event
          where id = ${event.aggregate_id}::uuid and provider = ${provider} for update`.execute(
          trx,
        );
        const stored = rows[0];
        const ref = String(stored?.payload['reference'] ?? '');
        if (!stored || stored.processed_at || stored.payload['type'] !== 'payment.refunded') return;
        if (!ref.startsWith('RF-')) return;
        const amount = stored.payload['amount'] as
          { minor?: unknown; currency?: unknown } | undefined;
        const money = amount
          ? {
              minor: BigInt(String(amount.minor)),
              currency: String(amount.currency) as CurrencyCode,
            }
          : undefined;
        // P6-02: a refund of unmatched card money (RF-U-{intentId}) has no refund row.
        if (ref.startsWith('RF-U-')) {
          await applyUnmatchedRefundCallback(trx, ref, money);
          await sql`update integration.provider_event set processed_at = now()
                    where id = ${event.aggregate_id}::uuid`.execute(trx);
          return;
        }
        await applyRefundCallback(
          job,
          trx,
          ref,
          'SETTLED',
          amount
            ? {
                minor: BigInt(String(amount.minor)),
                currency: String(amount.currency) as CurrencyCode,
              }
            : undefined,
        );
        await sql`update integration.provider_event set processed_at = now()
                  where id = ${event.aggregate_id}::uuid`.execute(trx);
      });
    },
  };
}

/**
 * P12-01 · 17 §1: the customer is told about their transfer (payment received, taking longer, action
 * needed, failed at the bank, refund started and done, delivered). One transaction records the
 * messages (once per event, channel and person) and claims them for this run (a lease, so an
 * overlapping run sends nothing); then each is sent under its own reference and marked sent. A
 * failed send fails the run, so the message comes back and only what was not sent is sent again; the
 * last attempt the queue allows marks it FAILED with an alert. "Taking longer" is re-checked when it
 * goes out: a transfer no longer on its way (delivered, refunded) is not told it is late.
 */
/** A message provider call gives up after this long, well inside the claim (rule 6). */
export const NOTICE_SEND_TIMEOUT_MS = 30_000;

/**
 * Sends the claimed messages of one event outside any transaction, and records each outcome: a
 * failure goes back to QUEUED (or ends FAILED with an alert on the last attempt); a message the
 * provider took but whose record failed is counted as lost (its claim runs out and it goes again
 * under the same reference). Shared by the transfer and the KYC notices.
 */
async function sendNotices(
  messaging: () => MessagingPorts,
  tx: <T>(fn: (trx: Transaction<unknown>) => Promise<T>) => Promise<T>,
  tenantId: string,
  eventId: string,
  pending: readonly PendingNotice[],
  timeoutMs: number,
): Promise<{ failed: number; lost: number }> {
  const ports = pending.length > 0 ? messaging() : null;
  let failed = 0;
  let lost = 0;
  for (const notice of pending) {
    if (!ports) break;
    let sent: Awaited<ReturnType<typeof ports.email.send>>;
    try {
      sent = await sendWithin(
        notice.channel === 'EMAIL'
          ? ports.email.send(notice.message)
          : ports.sms.send(notice.message),
        timeoutMs,
      );
    } catch (error) {
      failed += 1;
      // The error class (or our timeout code) only: a provider's text can carry the address.
      const label =
        error instanceof Error
          ? error.message === 'NOTICE_SEND_TIMEOUT'
            ? 'NOTICE_SEND_TIMEOUT'
            : error.name
          : typeof error;
      const final = await tx((trx) => markNoticeFailed(trx, notice, label, MAX_READS));
      if (final) noticeFailedAlert(tenantId, notice.id, eventId);
      continue;
    }
    // Outside the send's try: once the provider has the message, a failure to record it must not
    // count as a failed send. The row stays SENDING until its claim runs out; the next run then
    // sends it again under the same notify-<id> reference, which a live provider must dedupe on
    // (OQ-98).
    const marked = await tx((trx) => markNoticeSent(trx, notice, sent.providerMessageId)).catch(
      () => false,
    );
    if (!marked) lost += 1; // overran the claim, or the record failed: the event comes back
  }
  return { failed, lost };
}

/** A provider call that has not answered in `ms` counts as failed (it is retried under the same
 *  reference, which the provider can dedupe). */
function sendWithin<T>(call: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('NOTICE_SEND_TIMEOUT')), ms);
    call.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error('NOTICE_SEND_FAILED'));
      },
    );
  });
}

function noticeFailedAlert(tenantId: string, messageId: string, eventId: string): void {
  // Ids only, never the address or the text (rule 11).
  console.error(
    JSON.stringify({
      level: 'error',
      msg: 'customer message not sent',
      alert: 'notify.failed',
      tenantId,
      messageId,
      eventId,
    }),
  );
}

export function transferNoticeConsumer(deps: {
  messaging: () => MessagingPorts;
  sendTimeoutMs?: number;
}): RunConsumer {
  const timeoutMs = deps.sendTimeoutMs ?? NOTICE_SEND_TIMEOUT_MS;
  return {
    name: 'transfer.notify',
    queue: 'q_notifications',
    eventTypes: TRANSFER_NOTICE_EVENTS,
    run: async (event, db) => {
      const kind = transferNotice(event.event_type, event.payload);
      const tenantId = event.tenant_id;
      if (!kind || !tenantId) return;
      const tx = <T>(fn: (trx: Transaction<unknown>) => Promise<T>) =>
        withPlatform(db, { actorType: 'SYSTEM', actorId: null }, fn);
      const nothing = { pending: [] as PendingNotice[], claimedElsewhere: false };
      const { pending, claimedElsewhere } = await tx(async (trx) => {
        const facts = await transferNoticeFacts(trx, tenantId, event.aggregate_id);
        if (!facts) return nothing;
        if (kind === 'takingLonger' && !facts.onItsWay) return nothing;
        const person = await accountContactForMessage(trx, facts.accountId);
        const brand = await tenantBrandName(trx, tenantId);
        if (!person || !brand) return nothing; // nobody active to tell: nothing is recorded
        const channelsOn: Record<NoticeChannel, boolean> = {
          EMAIL: await readSetting(trx, 'notify.email'),
          SMS: await readSetting(trx, 'notify.sms'),
        };
        return queueTransferNotices(trx, {
          tenantId,
          transferId: event.aggregate_id,
          eventId: event.event_id,
          kind,
          brand,
          ref: facts.ref,
          total: facts.total,
          receive: facts.receive,
          person: { accountId: facts.accountId, ...person },
          channelsOn,
        });
      });
      const { failed, lost } = await sendNotices(
        deps.messaging,
        tx,
        tenantId,
        event.event_id,
        pending,
        timeoutMs,
      );
      // The event counts as handled only when every message of it is SENT or FAILED: otherwise the
      // run fails and the queue brings the event back (then dead-letters it, see onDeadLetter).
      if (failed > 0) throw new Error(`${failed} transfer notice(s) not sent`);
      if (claimedElsewhere || lost > 0) throw new Error('transfer notice claimed by another run');
    },
    onDeadLetter: async (event, db) => {
      const tenantId = event.tenant_id;
      if (!tenantId) return;
      const ids = await withPlatform(db, { actorType: 'SYSTEM', actorId: null }, (trx) =>
        failUnsentNotices(trx, tenantId, event.event_id),
      );
      for (const id of ids) noticeFailedAlert(tenantId, id, event.event_id);
    },
  };
}

/** C3-02, C3-04: the applicant events that may tell the customer something (kycNotice). */
export const KYC_NOTICE_EVENTS = [
  'kyc_applicant.info_requested',
  'kyc_applicant.approved',
  'kyc_applicant.rejected',
];

/**
 * C3-02, C3-04 (OQ-225): tells the customer, by email, that a document is needed or how their
 * request to raise a limit ended, never why (rule 12). Recorded, claimed and sent like the transfer
 * notices: one message per event and person, retried under the same reference.
 */
export function kycNoticeConsumer(deps: {
  messaging: () => MessagingPorts;
  sendTimeoutMs?: number;
}): RunConsumer {
  const timeoutMs = deps.sendTimeoutMs ?? NOTICE_SEND_TIMEOUT_MS;
  return {
    name: 'kyc.notify',
    queue: 'q_notifications',
    eventTypes: KYC_NOTICE_EVENTS,
    run: async (event, db) => {
      const tenantId = event.tenant_id;
      if (!tenantId) return;
      const tx = <T>(fn: (trx: Transaction<unknown>) => Promise<T>) =>
        withPlatform(db, { actorType: 'SYSTEM', actorId: null }, fn);
      const nothing = { pending: [] as PendingNotice[], claimedElsewhere: false };
      const { pending, claimedElsewhere } = await tx(async (trx) => {
        const applicant = await lockApplicant(trx, event.aggregate_id);
        if (!applicant || applicant.subjectType !== 'CUSTOMER') return nothing;
        const kind = kycNotice(event.event_type, applicant);
        if (!kind) return nothing;
        const accountId = await customerAccountId(trx, applicant.subjectId);
        const person = accountId ? await accountContactForMessage(trx, accountId) : null;
        const brand = await tenantBrandName(trx, tenantId);
        if (!accountId || !person || !brand) return nothing; // nobody active to tell
        return queueKycNotice(trx, {
          tenantId,
          eventId: event.event_id,
          applicantId: applicant.id,
          kind,
          brand,
          person: { accountId, ...person },
          emailOn: await readSetting(trx, 'notify.email'),
        });
      });
      const { failed, lost } = await sendNotices(
        deps.messaging,
        tx,
        tenantId,
        event.event_id,
        pending,
        timeoutMs,
      );
      if (failed > 0) throw new Error(`${failed} kyc notice(s) not sent`);
      if (claimedElsewhere || lost > 0) throw new Error('kyc notice claimed by another run');
    },
    onDeadLetter: async (event, db) => {
      const tenantId = event.tenant_id;
      if (!tenantId) return;
      const ids = await withPlatform(db, { actorType: 'SYSTEM', actorId: null }, (trx) =>
        failUnsentNotices(trx, tenantId, event.event_id),
      );
      for (const id of ids) noticeFailedAlert(tenantId, id, event.event_id);
    },
  };
}

/**
 * C2-05 (OQ-194): the forgot-password link email, sent by the worker so the request answers the same
 * for every email address whether the provider is up or not. The link is re-checked first (a used,
 * replaced or expired link is not sent); the reference is deterministic, so a retry after a timeout
 * cannot send two different links. A send failure fails the run and the queue tries again; after the
 * last attempt the dead letter alerts (ids only).
 */
export function passwordResetLinkConsumer(deps: {
  messaging: () => MessagingPorts;
  /** The link-token key, deriveKey(OTP_CODE_KEY, 'pwreset-link') (resetLinkToken, OQ-160). */
  linkKey: () => string | undefined;
  /** CUSTOMER_WEB_URL. */
  webUrl: () => string | undefined;
  now?: () => Date;
  sendTimeoutMs?: number;
}): RunConsumer {
  return {
    name: 'identity.password-reset-link',
    queue: 'q_notifications',
    eventTypes: [PASSWORD_RESET_REQUESTED],
    run: async (event, db) => {
      const linkKey = deps.linkKey();
      const webUrl = deps.webUrl();
      if (!linkKey || !webUrl) throw new Error('OTP_CODE_KEY and CUSTOMER_WEB_URL are required');
      const resetId = String(event.payload['resetId'] ?? event.aggregate_id);
      const message = await withPlatform(db, { actorType: 'SYSTEM', actorId: null }, (trx) =>
        resetLinkEmail(trx, resetId, { linkKey, webUrl, ...(deps.now ? { now: deps.now } : {}) }),
      );
      if (!message) return;
      await sendWithin(
        deps.messaging().email.send(message),
        deps.sendTimeoutMs ?? NOTICE_SEND_TIMEOUT_MS,
      );
    },
    onDeadLetter: async (event) => {
      console.error(
        JSON.stringify({
          level: 'error',
          msg: 'forgot-password link not sent',
          alert: 'auth.password_reset.link_failed',
          tenantId: event.tenant_id,
          resetId: event.aggregate_id,
          eventId: event.event_id,
        }),
      );
    },
  };
}

// The mock trade book lives as long as the worker instance.
let workerTrades: FxTradePort | undefined;

// One card acquirer adapter for the worker; mock mode needs the same local webhook secret as the API.
let workerCard: CardPort | undefined;
const cardFromEnv = () =>
  (workerCard ??= cardPort(process.env.CONNECTOR_MODE, {
    mockWebhookSecret: process.env.MOCK_CARD_WEBHOOK_SECRET,
    mockChallengeUrl: process.env.MOCK_CARD_CHALLENGE_URL,
  }));

// One FX rate adapter for the worker (late settlement is priced from fresh rates, BR-TR-12).
let workerRates: FxRatePort | undefined;

// One partner adapter for the worker (the mock keeps its payouts in files).
let workerPayouts: PayoutPort | undefined;
const payoutsFromEnv = () => (workerPayouts ??= payoutPort(process.env.CONNECTOR_MODE));

let workerBank: RefundToSourcePort | undefined;
const bankFromEnv = () => (workerBank ??= refundToSourcePort(process.env.CONNECTOR_MODE));

// One keyring (and key cache) for the worker. A missing key fails the message, never the check.
let workerKeyring: TenantKeyring | undefined;
const keyringFromEnv = () =>
  (workerKeyring ??= tenantKeyring(envKeyProvider(process.env.FIELD_ENC_KEY ?? '')));

const refundDeps: RefundConsumerDeps = {
  card: cardFromEnv,
  bank: bankFromEnv,
  rates: () => (workerRates ??= fxRatePort(process.env.CONNECTOR_MODE)),
};

// One messaging adapter pair for the worker (mock: the outbox files of MOCK_OUTBOX_DIR).
let workerMessaging: MessagingPorts | undefined;
const messagingFromEnv = () =>
  (workerMessaging ??= messagingPorts(
    process.env.CONNECTOR_MODE,
    process.env.MOCK_OUTBOX_DIR || undefined,
  ));

/**
 * C9-02 (10 §3 P-11, 07 §12): a WALLET_TOPUP payment's events. A capture credits the wallet once
 * (key WALLET_TOPUP:{walletTxId}) and completes its transaction; a failure marks it FAILED. The transfers
 * consumer of the same events ignores this purpose.
 */
export function walletTopUpConsumer(now: () => Date = () => new Date()): HandleConsumer {
  return {
    name: 'wallet.on-payment',
    queue: 'q_transfer_steps',
    // C9-02 review: an expired or cancelled payment fails its top-up too (OQ-285).
    eventTypes: ['payment.captured', 'payment.failed', 'payment.expired', 'payment.cancelled'],
    handle: async (event, trx) => onTopUpPaymentEvent(trx, event, now()),
  };
}
// One ID provider adapter and one document store for the worker (mock: the same local webhook
// secret as the API, and the files of MOCK_STORAGE_DIR).
let workerKyc: KycPort | undefined;
const kycFromEnv = () =>
  (workerKyc ??= kycPort(process.env.CONNECTOR_MODE, {
    mockWebhookSecret: process.env.MOCK_KYC_WEBHOOK_SECRET,
  }));
let workerDocuments: DocumentPorts | undefined;
// C3-01: the per-environment key of the cross-tenant person identity hashes (BR-KYC-09, OQ-161).
let workerHasher: PersonIdentityHasher | undefined;
const documentsFromEnv = () =>
  (workerDocuments ??= documentPorts(
    process.env.CONNECTOR_MODE,
    process.env.API_PUBLIC_URL || 'http://localhost:3002',
    process.env.MOCK_STORAGE_DIR || undefined,
  ));

export const consumers: readonly Consumer[] = [
  paymentConsumer({ rates: () => (workerRates ??= fxRatePort(process.env.CONNECTOR_MODE)) }),
  cardCheckSchedulerConsumer(),
  cardCheckConsumer({ card: cardFromEnv }),
  cardWebhookConsumer({ card: cardFromEnv }),
  timerSchedulingConsumer(),
  timerConsumer(),
  screeningConsumer({
    screening: () => screeningPort(process.env.CONNECTOR_MODE),
    keyring: keyringFromEnv,
  }),
  fxBookingConsumer({
    trades: () => (workerTrades ??= fxTradePort(process.env.CONNECTOR_MODE)),
  }),
  payoutConsumer({
    payouts: payoutsFromEnv,
    keyring: keyringFromEnv,
    screening: () => screeningPort(process.env.CONNECTOR_MODE),
  }),
  payoutPollConsumer({ payouts: payoutsFromEnv, keyring: keyringFromEnv }),
  payoutNotFoundConsumer({ payouts: payoutsFromEnv, keyring: keyringFromEnv }),
  refundStartConsumer(),
  refundApprovalConsumer(),
  refundExecuteConsumer(refundDeps),
  refundCallbackConsumer(refundDeps),
  unmatchedRefundConsumer({ card: cardFromEnv }),
  transferNoticeConsumer({ messaging: messagingFromEnv }),
  kycNoticeConsumer({ messaging: messagingFromEnv }),
  kycWebhookConsumer({
    provider: MOCK_KYC_PROVIDER,
    kyc: kycFromEnv,
    documents: documentsFromEnv,
    decide: queueKycDecision,
  }),
  kycDecisionConsumer({
    kyc: kycFromEnv,
    screening: () => screeningPort(process.env.CONNECTOR_MODE),
    keyring: keyringFromEnv,
    hasher: () => (workerHasher ??= personIdentityHasher(process.env.IDENTITY_HASH_KEY ?? '')),
  }),
  passwordResetLinkConsumer({
    messaging: messagingFromEnv,
    // OQ-160: the same derived key the API stores the token's hash with.
    linkKey: () =>
      process.env.OTP_CODE_KEY ? deriveKey(process.env.OTP_CODE_KEY, 'pwreset-link') : undefined,
    webUrl: () => process.env.CUSTOMER_WEB_URL,
  }),
  walletTopUpConsumer(),
];
