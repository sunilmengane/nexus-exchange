// story: P9-01 · 12 §6 (KYC magic first names) · P11-02 · EC-ST-14 · The mock identity provider's
// scenarios. Fake names only; the magic first names are Green, Red and Amber.
import { describe, expect, it } from 'vitest';
import { kycPort } from '../kyc';
import { KYC_LEVEL_BASIC, KycWebhookSignatureError } from '../ports/kyc';
import { MOCK_KYC_PROVIDER, mockKyc, signMockKycWebhook } from './mock-kyc';

const SECRET = 'local-mock-kyc-secret-0001';
const NOW = 1_800_000_000_000;
const kyc = () => mockKyc({ webhookSecret: SECRET, now: () => NOW });
const create = (port: ReturnType<typeof kyc>, firstName: string, externalRef = 'cust-1') =>
  port.createApplicant({ externalRef, level: KYC_LEVEL_BASIC, firstName, lastName: 'Okafor' });

describe('mock KYC provider (12 §6)', () => {
  it('P9-01 keeps one applicant per external reference', async () => {
    const port = kyc();
    const a = await create(port, 'Green');
    expect(await create(port, 'Green')).toEqual(a);
    expect((await create(port, 'Green', 'cust-2')).providerApplicantId).not.toBe(
      a.providerApplicantId,
    );
    // A fresh instance (another serverless invocation) answers the same.
    expect(await create(kyc(), 'Green')).toEqual(a);
  });

  it.each([
    ['Green', 'kyc.applicant_reviewed', 'GREEN', []],
    ['green ', 'kyc.applicant_reviewed', 'GREEN', []],
    ['Red', 'kyc.applicant_reviewed', 'RED', ['UNSATISFACTORY_PHOTOS']],
    ['Amber', 'kyc.applicant_on_hold', 'AMBER', []],
    ['Ada', 'kyc.applicant_reviewed', 'GREEN', []],
  ] as const)('first name %s completes as %s %s', async (name, type, answer, labels) => {
    const port = kyc();
    const { providerApplicantId } = await create(port, name);
    expect(await port.getResult(providerApplicantId)).toEqual({ answer: 'PENDING', labels: [] });
    const hook = port.complete(providerApplicantId, 'cust-1');
    const event = port.parseWebhook(hook.body, hook.headers);
    expect(event).toMatchObject({
      type,
      providerApplicantId,
      externalRef: 'cust-1',
      answer,
      labels,
    });
    expect(await port.getResult(providerApplicantId)).toEqual({ answer, labels });
    // No personal data travels in the webhook.
    expect(hook.body).not.toMatch(/okafor/i);
  });

  it('a retry is a new provider event; the same completion is the same event', async () => {
    const port = kyc();
    const { providerApplicantId } = await create(port, 'Red');
    const first = port.parseWebhook(...pair(port.complete(providerApplicantId, 'cust-1', '1')));
    const same = port.parseWebhook(...pair(port.complete(providerApplicantId, 'cust-1', '1')));
    const retry = port.parseWebhook(...pair(port.complete(providerApplicantId, 'cust-1', '2')));
    expect(same?.eventId).toBe(first?.eventId);
    expect(retry?.eventId).not.toBe(first?.eventId);
  });

  it('review fix: an event carries its provider review and time; a resend keeps the review', async () => {
    const port = kyc();
    const { providerApplicantId } = await create(port, 'Red');
    const first = port.parseWebhook(...pair(port.complete(providerApplicantId, 'cust-1', '1')));
    const resent = port.parseWebhook(
      ...pair(port.complete(providerApplicantId, 'cust-1', '1', '2')),
    );
    const retry = port.parseWebhook(...pair(port.complete(providerApplicantId, 'cust-1', '2')));
    expect(first?.occurredAt).toBe(new Date(NOW).toISOString());
    expect(resent?.eventId).not.toBe(first?.eventId);
    expect(resent?.reviewId).toBe(first?.reviewId);
    expect(retry?.reviewId).not.toBe(first?.reviewId);
  });

  it('refuses a bad signature, a replay outside 5 minutes and a missing header', async () => {
    const port = kyc();
    const { providerApplicantId } = await create(port, 'Green');
    const hook = port.complete(providerApplicantId, 'cust-1');
    const wrong = signMockKycWebhook('another-secret-0000001', JSON.parse(hook.body), NOW / 1000);
    expect(() => port.parseWebhook(wrong.body, wrong.headers)).toThrow(KycWebhookSignatureError);
    const old = signMockKycWebhook(SECRET, JSON.parse(hook.body), NOW / 1000 - 301);
    expect(() => port.parseWebhook(old.body, old.headers)).toThrow(KycWebhookSignatureError);
    expect(() =>
      port.parseWebhook(hook.body, { ...hook.headers, 'webhook-signature': undefined }),
    ).toThrow(KycWebhookSignatureError);
    expect(() => port.parseWebhook(`${hook.body} `, hook.headers)).toThrow(
      KycWebhookSignatureError,
    );
  });

  it('a verified event of a kind we do not use is null', () => {
    const hook = signMockKycWebhook(
      SECRET,
      {
        type: 'applicantPersonalInfoChanged',
        eventId: 'e-1',
        applicantId: 'x',
        externalUserId: 'y',
        reviewId: 'r-1',
        createdAtMs: NOW,
      },
      NOW / 1000,
    );
    expect(kyc().parseWebhook(hook.body, hook.headers)).toBeNull();
  });

  it('gives an SDK token that expires, and the images of a completed applicant', async () => {
    const port = kyc();
    const { providerApplicantId } = await create(port, 'Green');
    const token = await port.sdkToken(providerApplicantId, KYC_LEVEL_BASIC);
    expect(token.token).toMatch(/^mocksdk_/);
    expect(token.expiresAt.getTime()).toBe(NOW + 10 * 60 * 1000);
    // C3-01: the mock SDK page finishes the check with its token, which names the applicant.
    expect(port.applicantOfSdkToken(token.token)).toBe(providerApplicantId);
    expect(port.applicantOfSdkToken(`${token.token.slice(0, -2)}xx`)).toBeNull();
    const other = mockKyc({ webhookSecret: 'another-local-secret-0123', now: () => NOW });
    expect(other.applicantOfSdkToken(token.token)).toBeNull();
    const later = mockKyc({ webhookSecret: SECRET, now: () => NOW + 11 * 60 * 1000 });
    expect(later.applicantOfSdkToken(token.token)).toBeNull();
    const images = await port.getDocuments(providerApplicantId);
    expect(images.map((i) => [i.kind, i.mime])).toEqual([
      ['ID_DOCUMENT', 'image/png'],
      ['SELFIE', 'image/png'],
    ]);
    expect(new Set(images.map((i) => i.imageId)).size).toBe(2);
    expect(images.every((i) => i.bytes.byteLength > 0)).toBe(true);
  });

  it('EC-ST-14 is refused in production and needs its local secret', () => {
    expect(kycPort('mock', { mockWebhookSecret: SECRET }, 'preview').provider).toBe(
      MOCK_KYC_PROVIDER,
    );
    expect(() => kycPort('mock', { mockWebhookSecret: SECRET }, 'production')).toThrow(
      /production/,
    );
    expect(() => kycPort('mock', { mockWebhookSecret: 'short' }, 'preview')).toThrow(
      /MOCK_KYC_WEBHOOK_SECRET/,
    );
    expect(() => kycPort('live', { mockWebhookSecret: SECRET }, 'preview')).toThrow(/no live KYC/);
  });
});

function pair(hook: { body: string; headers: Record<string, string> }) {
  return [hook.body, hook.headers] as const;
}
