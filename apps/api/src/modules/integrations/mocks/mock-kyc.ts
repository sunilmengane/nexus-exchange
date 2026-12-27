// story: P9-01 · 12 §6 (KYC: first name Green -> auto approve, Red -> reject, Amber -> review) ·
// P11-02 · rule 9 · 19 · Offline identity provider: nothing leaves the machine. The applicant id
// carries its scenario (taken from the first name when it is created), so the mock needs no shared
// state across serverless invocations; getResult remembers only what this instance completed, like
// the card mock's getPayment. `complete` stands in for the provider finishing its checks: it returns
// the signed webhook the provider would send (Sumsub-shaped body, Standard Webhooks signature). Any
// other first name passes, like any other test card. Images are tiny FAKE PNGs.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  KycWebhookSignatureError,
  type KycAnswer,
  type KycDocumentImage,
  type KycEvent,
  type KycEventType,
  type KycPort,
} from '../ports/kyc';

export const MOCK_KYC_PROVIDER = 'mock-kyc';
const REPLAY_WINDOW_SECONDS = 5 * 60;
/** The provider's SDK token lifetime (a provider behaviour, not ours). */
const SDK_TOKEN_SECONDS = 10 * 60;

type Scenario = 'g' | 'r' | 'a';

const sha = (s: string, n: number) => createHash('sha256').update(s).digest('hex').slice(0, n);

function scenarioOf(firstName: string): Scenario {
  switch (firstName.trim().toLowerCase()) {
    case 'red':
      return 'r';
    case 'amber':
      return 'a';
    default:
      return 'g';
  }
}

const APPLICANT_ID = /^mockkyc_[0-9a-f]{24}_([gra])$/;

function scenarioOfApplicant(providerApplicantId: string): Scenario {
  const match = APPLICANT_ID.exec(providerApplicantId);
  if (!match?.[1]) throw new Error('mock kyc: unknown applicant');
  return match[1] as Scenario;
}

/** The provider's webhook body (Sumsub-shaped). */
export interface MockKycWire {
  readonly type: string;
  readonly eventId: string;
  readonly applicantId: string;
  readonly externalUserId: string;
  /** The review (one attempt) this event reports; a resend keeps it. */
  readonly reviewId: string;
  /** When the provider made the event, in epoch milliseconds. */
  readonly createdAtMs: number;
  readonly reviewResult?: { readonly reviewAnswer: string; readonly rejectLabels: string[] };
}

const WIRE_TYPES: Readonly<Record<string, KycEventType>> = {
  applicantReviewed: 'kyc.applicant_reviewed',
  applicantPending: 'kyc.applicant_pending',
  applicantOnHold: 'kyc.applicant_on_hold',
};

export interface SignedKycWebhook {
  readonly headers: Record<string, string>;
  readonly body: string;
}

/** Signs a body the way the mock provider sends it (Standard Webhooks HMAC-SHA256). */
export function signMockKycWebhook(
  secret: string,
  wire: MockKycWire,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): SignedKycWebhook {
  const body = JSON.stringify(wire);
  const id = `mockkycmsg_${sha(body, 16)}`;
  const ts = String(Math.floor(nowSeconds));
  const sig = createHmac('sha256', secret).update(`${id}.${ts}.${body}`).digest('base64');
  return {
    headers: { 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}` },
    body,
  };
}

// A 1x1 PNG followed by a FAKE marker: an image a viewer opens, never a real document.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const fakeImage = (label: string) =>
  new Uint8Array(Buffer.concat([PNG, Buffer.from(`\nFAKE mock ${label}\n`)]));

export interface MockKycOptions {
  /** HMAC key of the mock's webhooks. A local, made-up value: never a real provider secret. */
  readonly webhookSecret: string;
  readonly now?: () => number;
}

export interface MockKycPort extends KycPort {
  /**
   * The provider finishes its checks: the signed webhook it sends. `attempt` tells a retry (a new
   * provider review) from the same one; `delivery` resends the same review as a new event.
   */
  complete(
    providerApplicantId: string,
    externalRef: string,
    attempt?: string,
    delivery?: string,
  ): SignedKycWebhook;
  /** C3-01: the applicant an SDK token of this mock was given for, or null (forged or expired). */
  applicantOfSdkToken(token: string): string | null;
}

export function mockKyc(opts: MockKycOptions): MockKycPort {
  const completed = new Set<string>();
  const nowMs = () => opts.now?.() ?? Date.now();
  const nowSeconds = () => Math.floor(nowMs() / 1000);
  const tokenMac = (body: string) =>
    createHmac('sha256', opts.webhookSecret).update(`sdk:${body}`).digest('base64url');

  const resultOf = (s: Scenario): { answer: KycAnswer; labels: string[] } =>
    s === 'g'
      ? { answer: 'GREEN', labels: [] }
      : s === 'r'
        ? { answer: 'RED', labels: ['UNSATISFACTORY_PHOTOS'] }
        : { answer: 'AMBER', labels: [] };

  return {
    provider: MOCK_KYC_PROVIDER,

    async createApplicant(req) {
      if (req.externalRef.length === 0) throw new Error('mock kyc: external reference required');
      return {
        providerApplicantId: `mockkyc_${sha(`app:${req.externalRef}`, 24)}_${scenarioOf(req.firstName)}`,
      };
    },

    async sdkToken(providerApplicantId, level) {
      scenarioOfApplicant(providerApplicantId);
      const expiresAt = new Date(nowMs() + SDK_TOKEN_SECONDS * 1000);
      const body = Buffer.from(
        JSON.stringify({ a: providerApplicantId, l: level, e: expiresAt.getTime() }),
      ).toString('base64url');
      return { token: `mocksdk_${body}.${tokenMac(body)}`, expiresAt };
    },

    applicantOfSdkToken(token) {
      const match = /^mocksdk_([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(token);
      if (!match?.[1] || !match[2]) return null;
      const expected = Buffer.from(tokenMac(match[1]));
      const given = Buffer.from(match[2]);
      if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
      const claims = JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8')) as {
        a?: unknown;
        e?: unknown;
      };
      if (typeof claims.a !== 'string' || typeof claims.e !== 'number' || claims.e <= nowMs()) {
        return null;
      }
      return claims.a;
    },

    async getResult(providerApplicantId) {
      const s = scenarioOfApplicant(providerApplicantId);
      return completed.has(providerApplicantId) ? resultOf(s) : { answer: 'PENDING', labels: [] };
    },

    // Every mock applicant has its own FAKE document number, so the mock never makes duplicates:
    // BR-KYC-09's document match is tested with numbers given by the test (OQ-163).
    async getIdDocument(providerApplicantId) {
      scenarioOfApplicant(providerApplicantId);
      return { country: 'GB', number: `MOCK${sha(`doc:${providerApplicantId}`, 9).toUpperCase()}` };
    },

    async getDocuments(providerApplicantId): Promise<KycDocumentImage[]> {
      scenarioOfApplicant(providerApplicantId);
      return [
        {
          imageId: `${providerApplicantId}-id-front`,
          kind: 'ID_DOCUMENT',
          fileName: 'id-document-front.png',
          mime: 'image/png',
          bytes: fakeImage('ID document'),
        },
        {
          imageId: `${providerApplicantId}-selfie`,
          kind: 'SELFIE',
          fileName: 'selfie.png',
          mime: 'image/png',
          bytes: fakeImage('selfie'),
        },
      ];
    },

    complete(providerApplicantId, externalRef, attempt = '1', delivery = '1') {
      const s = scenarioOfApplicant(providerApplicantId);
      completed.add(providerApplicantId);
      const result = resultOf(s);
      const type = s === 'a' ? 'applicantOnHold' : 'applicantReviewed';
      const resend = delivery === '1' ? '' : `:${delivery}`;
      return signMockKycWebhook(
        opts.webhookSecret,
        {
          type,
          eventId: `mockkycevt_${sha(`${providerApplicantId}:${type}:${attempt}${resend}`, 24)}`,
          applicantId: providerApplicantId,
          externalUserId: externalRef,
          reviewId: `mockkycrev_${sha(`${providerApplicantId}:${attempt}`, 24)}`,
          createdAtMs: nowMs(),
          reviewResult: {
            reviewAnswer: s === 'a' ? 'AMBER' : result.answer,
            rejectLabels: result.labels,
          },
        },
        nowSeconds(),
      );
    },

    parseWebhook(rawBody, headers): KycEvent | null {
      const id = headers['webhook-id'];
      const ts = headers['webhook-timestamp'];
      const sig = headers['webhook-signature'];
      if (!id || !ts || !sig || !/^\d{1,12}$/.test(ts)) throw new KycWebhookSignatureError();
      if (Math.abs(nowSeconds() - Number(ts)) > REPLAY_WINDOW_SECONDS)
        throw new KycWebhookSignatureError();
      const expected = createHmac('sha256', opts.webhookSecret)
        .update(`${id}.${ts}.${rawBody}`)
        .digest();
      const ok = sig.split(' ').some((part) => {
        const [v, value] = part.split(',', 2);
        if (v !== 'v1' || !value) return false;
        const given = Buffer.from(value, 'base64');
        return given.length === expected.length && timingSafeEqual(given, expected);
      });
      if (!ok) throw new KycWebhookSignatureError();

      const wire = JSON.parse(rawBody) as MockKycWire;
      const type = WIRE_TYPES[wire.type];
      if (!type) return null;
      const answer: KycAnswer =
        type === 'kyc.applicant_pending'
          ? 'PENDING'
          : type === 'kyc.applicant_on_hold'
            ? 'AMBER'
            : wire.reviewResult?.reviewAnswer === 'GREEN'
              ? 'GREEN'
              : 'RED';
      const createdAtMs = Number(wire.createdAtMs);
      return {
        type,
        eventId: String(wire.eventId),
        providerApplicantId: String(wire.applicantId),
        externalRef: String(wire.externalUserId),
        reviewId: String(wire.reviewId ?? ''),
        // An event without a valid time is unreadable to the consumer (it is never decided on).
        occurredAt: Number.isFinite(createdAtMs) ? new Date(createdAtMs).toISOString() : '',
        answer,
        labels: (wire.reviewResult?.rejectLabels ?? []).map(String),
      };
    },
  };
}

/** The mock's extra half (its "complete" call) is offered only by the mock itself. */
export function isMockKyc(port: KycPort): port is MockKycPort {
  return port.provider === MOCK_KYC_PROVIDER && 'complete' in port;
}
