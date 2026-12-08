// story: C8-01 · P11-02 (mock scenarios, 12 §6) · rule 9 · 19 · Offline pay by bank: nothing leaves
// the machine and no real bank is used. The mock plays the provider's API (OpenBankingPort) and its
// bank approval page (the customer website's /mock/open-banking page, which calls
// mockOpenBankingOutcome to send the webhooks). The bank the customer picks sets the scenario:
//   mock-bank-pay      approves; executed, then settled with the payer's name
//   mock-bank-reject   the customer refuses in their bank; failed (authorization_failed)
//   mock-bank-unknown  approves; executed, never settles (rule 6 polling, BR-TR-24 style escalation)
// getPayment remembers only what this instance created (no state across serverless invocations).
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Money } from '@nexus/core';
import {
  OpenBankingWebhookSignatureError,
  type OpenBankingBank,
  type OpenBankingPaymentStatus,
  type OpenBankingPort,
  type OpenBankingWebhookEvent,
} from '../ports/open-banking';

export const MOCK_OPEN_BANKING_PROVIDER = 'mock-open-banking';
const REPLAY_WINDOW_SECONDS = 5 * 60;

export const MOCK_BANKS: readonly OpenBankingBank[] = [
  { id: 'mock-bank-pay', name: 'Mock Bank (approves)', country: 'GB' },
  { id: 'mock-bank-reject', name: 'Mock Bank (declines)', country: 'GB' },
  { id: 'mock-bank-unknown', name: 'Mock Bank (never settles)', country: 'GB' },
];

const sha = (s: string, n: number) => createHash('sha256').update(s).digest('hex').slice(0, n);

export const mockOpenBankingPaymentId = (reference: string) =>
  `mockob_${sha(`ob:${reference}`, 24)}`;

type WireEvent = Omit<OpenBankingWebhookEvent, 'amount'> & {
  amount?: { minor: string; currency: string };
};

function toWire(e: OpenBankingWebhookEvent): WireEvent {
  return 'amount' in e
    ? { ...e, amount: { minor: e.amount.minor.toString(), currency: e.amount.currency } }
    : e;
}

function fromWire(w: WireEvent): OpenBankingWebhookEvent {
  if (w.amount === undefined) return w as OpenBankingWebhookEvent;
  return {
    ...w,
    amount: { minor: BigInt(w.amount.minor), currency: w.amount.currency as Money['currency'] },
  } as OpenBankingWebhookEvent;
}

export interface SignedOpenBankingWebhook {
  readonly headers: Record<string, string>;
  readonly body: string;
}

/** Signs events the way the mock provider would send them (Standard Webhooks HMAC-SHA256). */
export function signMockOpenBankingWebhook(
  secret: string,
  events: readonly OpenBankingWebhookEvent[],
  nowSeconds: number = Math.floor(Date.now() / 1000),
): SignedOpenBankingWebhook {
  const body = JSON.stringify({ events: events.map(toWire) });
  const id = `mockevt_${sha(body, 16)}`;
  const ts = String(nowSeconds);
  const sig = createHmac('sha256', secret).update(`${id}.${ts}.${body}`).digest('base64');
  return {
    headers: { 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}` },
    body,
  };
}

export interface MockOpenBankingOutcome {
  readonly reference: string;
  readonly bankId: string;
  readonly amount: Money;
  /** The name the mock bank reports for the paying account (BR-PI-04). */
  readonly payerName: string;
}

/** The webhook the mock bank page sends once the customer has approved or refused. */
export function mockOpenBankingOutcome(
  secret: string,
  outcome: MockOpenBankingOutcome,
  nowSeconds?: number,
): SignedOpenBankingWebhook {
  const { reference } = outcome;
  const providerPaymentId = mockOpenBankingPaymentId(reference);
  if (outcome.bankId === 'mock-bank-reject') {
    return signMockOpenBankingWebhook(
      secret,
      [
        {
          type: 'payment.failed',
          eventId: `mockevt_fail_${sha(reference, 16)}`,
          providerPaymentId,
          reference,
          failureReason: 'authorization_failed',
        },
      ],
      nowSeconds,
    );
  }
  const executed: OpenBankingWebhookEvent = {
    type: 'payment.executed',
    eventId: `mockevt_exec_${sha(reference, 16)}`,
    providerPaymentId,
    reference,
  };
  if (outcome.bankId === 'mock-bank-unknown') {
    return signMockOpenBankingWebhook(secret, [executed], nowSeconds);
  }
  return signMockOpenBankingWebhook(
    secret,
    [
      executed,
      {
        type: 'payment.settled',
        eventId: `mockevt_settle_${sha(reference, 16)}`,
        providerPaymentId,
        reference,
        amount: outcome.amount,
        payerName: outcome.payerName,
        payerAccount: '00-00-00 00000000',
      },
    ],
    nowSeconds,
  );
}

export interface MockOpenBankingOptions {
  /** HMAC key of the mock's webhooks. A local, made-up value: never a real provider secret. */
  readonly webhookSecret: string;
  /** The mock bank approval page (customer website). */
  readonly authUrl: string;
  readonly now?: () => number;
}

export function mockOpenBanking(opts: MockOpenBankingOptions): OpenBankingPort {
  const created = new Map<string, OpenBankingPaymentStatus>();
  const nowSeconds = () => Math.floor((opts.now?.() ?? Date.now()) / 1000);

  return {
    provider: MOCK_OPEN_BANKING_PROVIDER,

    async listBanks(country) {
      return MOCK_BANKS.filter((b) => b.country === country);
    },

    async createPayment(req) {
      if (req.amount.minor <= 0n) throw new Error('mock open banking: amount must be positive');
      if (!MOCK_BANKS.some((b) => b.id === req.bankId)) {
        throw new Error('mock open banking: unknown bank');
      }
      created.set(req.reference, 'AUTHORIZATION_REQUIRED');
      const url = new URL(opts.authUrl);
      url.searchParams.set('reference', req.reference);
      url.searchParams.set('bank', req.bankId);
      url.searchParams.set('return', req.returnUrl);
      // The mock bank page shows what is being paid and reports it back in its settled event.
      url.searchParams.set('amount', req.amount.minor.toString());
      url.searchParams.set('currency', req.amount.currency);
      return {
        providerPaymentId: mockOpenBankingPaymentId(req.reference),
        authUrl: url.toString(),
      };
    },

    async getPayment(reference) {
      return created.get(reference) ?? 'NOT_FOUND';
    },

    parseWebhook(headers, rawBody) {
      const id = headers['webhook-id'];
      const ts = headers['webhook-timestamp'];
      const sig = headers['webhook-signature'];
      if (!id || !ts || !sig || !/^\d{1,12}$/.test(ts))
        throw new OpenBankingWebhookSignatureError();
      if (Math.abs(nowSeconds() - Number(ts)) > REPLAY_WINDOW_SECONDS) {
        throw new OpenBankingWebhookSignatureError();
      }
      const expected = createHmac('sha256', opts.webhookSecret)
        .update(`${id}.${ts}.${rawBody}`)
        .digest();
      const ok = sig.split(' ').some((part) => {
        const [v, value] = part.split(',', 2);
        if (v !== 'v1' || !value) return false;
        const given = Buffer.from(value, 'base64');
        return given.length === expected.length && timingSafeEqual(given, expected);
      });
      if (!ok) throw new OpenBankingWebhookSignatureError();
      const parsed = JSON.parse(rawBody) as { events: WireEvent[] };
      return parsed.events.map(fromWire);
    },
  };
}
