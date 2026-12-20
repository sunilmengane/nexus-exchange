// story: C8-02, C8-05 · P11-02 (mock scenarios, 12 §6) · rule 9 · 19 · Offline card acquirer: nothing
// leaves the machine and no real card is ever used. The mock plays both halves of a real acquirer:
// its hosted fields (mockCardTokenise, standing in for the acquirer's iframe, which is the only
// place a card number is typed) and its server API (CardPort). Tokens carry their scenario, so the
// mock needs no shared state across serverless invocations; getPayment remembers only what this
// instance created. Test card numbers (any future expiry, any CVC):
//   4242 4242 4242 4242  Visa debit, paid at once (frictionless 3-D Secure)
//   4000 0000 0000 3220  Visa debit, 3-D Secure challenge (the mock challenge page picks the outcome)
//   4000 0000 0000 0002  Visa debit, declined (do_not_honour)
//   4000 0000 0000 9995  Visa debit, declined (insufficient_funds)
//   4000 0000 0000 0259  Visa debit, paid, then a chargeback (mockCardChargeback)
//   5555 5555 5555 4444  Mastercard credit (refused before 3-D Secure, BR-PI-08)
//   3782 822463 10005    Amex charge card (refused, BR-PI-08)
//   any other valid number: debit, paid at once. A refund of an amount ending in 13 minor units is
//   rejected.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Money } from '@nexus/core';
import {
  type CardDetails,
  type CardFunding,
  type CardPaymentStatus,
  type CardRefundLookup,
  type CardPort,
  type CardWebhookEvent,
  CardWebhookSignatureError,
} from '../ports/card';

export const MOCK_CARD_PROVIDER = 'mock-card';
const REPLAY_WINDOW_SECONDS = 5 * 60;

type Scenario = 'PAY' | 'CHALLENGE' | 'DECLINE' | 'DECLINE_FUNDS' | 'CHARGEBACK';

const PANS: Readonly<Record<string, { scenario: Scenario; funding: CardFunding }>> = {
  '4242424242424242': { scenario: 'PAY', funding: 'DEBIT' },
  '4000000000003220': { scenario: 'CHALLENGE', funding: 'DEBIT' },
  '4000000000000002': { scenario: 'DECLINE', funding: 'DEBIT' },
  '4000000000009995': { scenario: 'DECLINE_FUNDS', funding: 'DEBIT' },
  '4000000000000259': { scenario: 'CHARGEBACK', funding: 'DEBIT' },
  '5555555555554444': { scenario: 'PAY', funding: 'CREDIT' },
  '378282246310005': { scenario: 'PAY', funding: 'CHARGE' },
};

interface TokenBody {
  readonly s: Scenario;
  readonly d: CardDetails;
}

const sha = (s: string, n: number) => createHash('sha256').update(s).digest('hex').slice(0, n);

function luhnValid(pan: string): boolean {
  let sum = 0;
  for (let i = 0; i < pan.length; i += 1) {
    let digit = Number(pan[pan.length - 1 - i]);
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

function brandOf(pan: string): string {
  if (pan.startsWith('4')) return 'VISA';
  if (/^5[1-5]/.test(pan) || /^2[2-7]/.test(pan)) return 'MASTERCARD';
  if (/^3[47]/.test(pan)) return 'AMEX';
  return 'UNKNOWN';
}

export interface MockCardInput {
  readonly pan: string;
  readonly expMonth: number;
  readonly expYear: number;
  readonly cvc: string;
  readonly cardholderName: string;
}

/** The mock's hosted fields: card number in, token out. Throws on a number or CVC that is not valid. */
export function mockCardTokenise(input: MockCardInput): string {
  const pan = input.pan.replace(/\s+/g, '');
  if (!/^\d{12,19}$/.test(pan) || !luhnValid(pan))
    throw new Error('mock card: invalid card number');
  if (!/^\d{3,4}$/.test(input.cvc)) throw new Error('mock card: invalid CVC');
  const known = PANS[pan] ?? { scenario: 'PAY', funding: 'DEBIT' };
  const body: TokenBody = {
    s: known.scenario,
    d: {
      brand: brandOf(pan),
      last4: pan.slice(-4),
      expMonth: input.expMonth,
      expYear: input.expYear,
      funding: known.funding,
      issuerCountry: 'GB',
      fingerprint: `mockfp_${sha(`mock-card:${pan}`, 24)}`,
      cardholderName: input.cardholderName.trim() || null,
    },
  };
  return `tok_mock_${Buffer.from(JSON.stringify(body)).toString('base64url')}`;
}

function readToken(token: string): TokenBody | null {
  if (!token.startsWith('tok_mock_')) return null;
  try {
    return JSON.parse(
      Buffer.from(token.slice('tok_mock_'.length), 'base64url').toString(),
    ) as TokenBody;
  } catch {
    return null;
  }
}

const paymentId = (reference: string) => `mockpay_${sha(`pay:${reference}`, 24)}`;

/** Wire form of an event: amounts as strings (rule 1). */
type WireEvent = Omit<CardWebhookEvent, 'amount'> & {
  amount?: { minor: string; currency: string };
};

function toWire(e: CardWebhookEvent): WireEvent {
  return 'amount' in e
    ? { ...e, amount: { minor: e.amount.minor.toString(), currency: e.amount.currency } }
    : e;
}

function fromWire(w: WireEvent): CardWebhookEvent {
  if (w.amount === undefined) return w as CardWebhookEvent;
  return {
    ...w,
    amount: { minor: BigInt(w.amount.minor), currency: w.amount.currency as Money['currency'] },
  } as CardWebhookEvent;
}

export interface SignedWebhook {
  readonly headers: Record<string, string>;
  readonly body: string;
}

/** Signs events the way the mock acquirer would send them (Standard Webhooks HMAC-SHA256). */
export function signMockCardWebhook(
  secret: string,
  events: readonly CardWebhookEvent[],
  nowSeconds: number = Math.floor(Date.now() / 1000),
): SignedWebhook {
  const body = JSON.stringify({ events: events.map(toWire) });
  const id = `mockevt_${sha(body, 16)}`;
  const ts = String(nowSeconds);
  const sig = createHmac('sha256', secret).update(`${id}.${ts}.${body}`).digest('base64');
  return {
    headers: { 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}` },
    body,
  };
}

/** The webhook the mock challenge page sends when the customer passes or fails 3-D Secure. */
export function mockCardChallengeOutcome(
  secret: string,
  reference: string,
  passed: boolean,
  nowSeconds?: number,
): SignedWebhook {
  const providerPaymentId = paymentId(reference);
  const event: CardWebhookEvent = passed
    ? {
        type: 'payment.captured',
        eventId: `mockevt_cap_${sha(reference, 16)}`,
        providerPaymentId,
        reference,
      }
    : {
        type: 'payment.declined',
        eventId: `mockevt_3ds_${sha(reference, 16)}`,
        providerPaymentId,
        reference,
        declineCode: 'authentication_failed',
      };
  return signMockCardWebhook(secret, [event], nowSeconds);
}

/** The chargeback notice for a paid payment (test card 4000 0000 0000 0259). */
export function mockCardChargeback(
  secret: string,
  reference: string,
  amount: Money,
  nowSeconds?: number,
): SignedWebhook {
  return signMockCardWebhook(
    secret,
    [
      {
        type: 'payment.chargeback',
        eventId: `mockevt_cb_${sha(reference, 16)}`,
        providerPaymentId: paymentId(reference),
        reference,
        amount,
        reasonCode: '10.4',
      },
    ],
    nowSeconds,
  );
}

export interface MockCardOptions {
  /** HMAC key of the mock's webhooks. A local, made-up value: never a real acquirer secret. */
  readonly webhookSecret: string;
  /** The mock 3-D Secure challenge page. */
  readonly challengeUrl: string;
  readonly now?: () => number;
}

export function mockCard(opts: MockCardOptions): CardPort {
  const created = new Map<string, CardPaymentStatus>();
  const refunds = new Map<string, CardRefundLookup>();
  const nowSeconds = () => Math.floor((opts.now?.() ?? Date.now()) / 1000);

  return {
    provider: MOCK_CARD_PROVIDER,
    clientConfig: () => ({
      provider: MOCK_CARD_PROVIDER,
      publicKey: 'pk_mock_local',
      environment: 'SANDBOX',
    }),

    async describeToken(token) {
      return readToken(token)?.d ?? null;
    },

    async createPayment(req) {
      const t = readToken(req.token);
      if (!t) throw new Error('mock card: unknown token');
      if (req.amount.minor <= 0n) throw new Error('mock card: amount must be positive');
      const providerPaymentId = paymentId(req.reference);
      switch (t.s) {
        case 'CHALLENGE': {
          created.set(req.reference, 'REQUIRES_ACTION');
          const url = new URL(opts.challengeUrl);
          url.searchParams.set('reference', req.reference);
          url.searchParams.set('return', req.returnUrl);
          return { status: 'REQUIRES_ACTION', providerPaymentId, redirectUrl: url.toString() };
        }
        case 'DECLINE':
        case 'DECLINE_FUNDS':
          created.set(req.reference, 'DECLINED');
          return {
            status: 'DECLINED',
            providerPaymentId,
            declineCode: t.s === 'DECLINE' ? 'do_not_honour' : 'insufficient_funds',
          };
        default:
          created.set(req.reference, 'CAPTURED');
          return { status: 'CAPTURED', providerPaymentId };
      }
    },

    async getPayment(reference) {
      return created.get(reference) ?? 'NOT_FOUND';
    },

    async getRefund(reference) {
      return refunds.get(reference) ?? 'NOT_FOUND';
    },

    async refund(req) {
      if (req.amount.minor % 100n === 13n) {
        refunds.set(req.reference, 'REJECTED');
        return { status: 'REJECTED', reason: 'mock_refund_rejected' };
      }
      refunds.set(req.reference, 'SETTLED');
      return { status: 'ACCEPTED', providerRefundId: `mockrf_${sha(`rf:${req.reference}`, 24)}` };
    },

    parseWebhook(headers, rawBody) {
      const id = headers['webhook-id'];
      const ts = headers['webhook-timestamp'];
      const sig = headers['webhook-signature'];
      if (!id || !ts || !sig || !/^\d{1,12}$/.test(ts)) throw new CardWebhookSignatureError();
      if (Math.abs(nowSeconds() - Number(ts)) > REPLAY_WINDOW_SECONDS)
        throw new CardWebhookSignatureError();
      const expected = createHmac('sha256', opts.webhookSecret)
        .update(`${id}.${ts}.${rawBody}`)
        .digest();
      const ok = sig.split(' ').some((part) => {
        const [v, value] = part.split(',', 2);
        if (v !== 'v1' || !value) return false;
        const given = Buffer.from(value, 'base64');
        return given.length === expected.length && timingSafeEqual(given, expected);
      });
      if (!ok) throw new CardWebhookSignatureError();
      const parsed = JSON.parse(rawBody) as { events: WireEvent[] };
      return parsed.events.map(fromWire);
    },
  };
}
