// story: C8-01 · 12 §4.1 · BR-PI-05 · rule 9 · The offline pay-by-bank mock and its adapter switch.
import { describe, expect, it } from 'vitest';
import { MockInProductionError } from '../messaging';
import { openBankingPort } from '../open-banking';
import { OpenBankingWebhookSignatureError } from '../ports/open-banking';
import {
  MOCK_OPEN_BANKING_PROVIDER,
  mockOpenBanking,
  mockOpenBankingOutcome,
  mockOpenBankingPaymentId,
  signMockOpenBankingWebhook,
} from './mock-open-banking';

const SECRET = 'local-mock-secret-0123456789';
const NOW = 1_800_000_000;
const port = () =>
  mockOpenBanking({
    webhookSecret: SECRET,
    authUrl: 'http://localhost:3000/mock/open-banking',
    now: () => NOW * 1000,
  });
const GBP = (minor: bigint) => ({ minor, currency: 'GBP' as const });
const req = {
  reference: '7d1f2c4e-1111-4abc-8def-000000000001',
  amount: GBP(30300n),
  bankId: 'mock-bank-pay',
  returnUrl: 'http://localhost:3000/send/return',
  statementReference: 'NX-261206-7KQ2MZ',
};

describe('mock open banking (C8-01)', () => {
  it('lists the mock banks for GB only', async () => {
    const p = port();
    expect((await p.listBanks('GB')).map((b) => b.id)).toEqual([
      'mock-bank-pay',
      'mock-bank-reject',
      'mock-bank-unknown',
    ]);
    expect(await p.listBanks('DE')).toEqual([]);
  });

  it('starts a payment with a deterministic id and the approval page URL (rule 5)', async () => {
    const p = port();
    const started = await p.createPayment(req);
    expect(started.providerPaymentId).toBe(mockOpenBankingPaymentId(req.reference));
    const url = new URL(started.authUrl);
    expect(url.pathname).toBe('/mock/open-banking');
    expect(url.searchParams.get('reference')).toBe(req.reference);
    expect(url.searchParams.get('bank')).toBe('mock-bank-pay');
    expect(url.searchParams.get('return')).toBe(req.returnUrl);
    expect((await p.createPayment(req)).providerPaymentId).toBe(started.providerPaymentId);
    expect(await p.getPayment(req.reference)).toBe('AUTHORIZATION_REQUIRED');
    expect(await p.getPayment('other')).toBe('NOT_FOUND');
    expect(p.provider).toBe(MOCK_OPEN_BANKING_PROVIDER);
  });

  it('refuses an unknown bank or a non-positive amount', async () => {
    await expect(port().createPayment({ ...req, bankId: 'real-bank' })).rejects.toThrow();
    await expect(port().createPayment({ ...req, amount: GBP(0n) })).rejects.toThrow();
  });

  it('an approving bank sends executed then settled, with the payer name (BR-PI-04)', () => {
    const signed = mockOpenBankingOutcome(
      SECRET,
      { reference: req.reference, bankId: 'mock-bank-pay', amount: req.amount, payerName: 'T Ade' },
      NOW,
    );
    const events = port().parseWebhook(signed.headers, signed.body);
    expect(events.map((e) => e.type)).toEqual(['payment.executed', 'payment.settled']);
    const settled = events[1];
    expect(settled?.type === 'payment.settled' && settled.amount).toEqual(GBP(30300n));
    expect(settled?.type === 'payment.settled' && settled.payerName).toBe('T Ade');
    // Same outcome, same event ids: a resend is deduped by provider event id (P6-02).
    const again = mockOpenBankingOutcome(
      SECRET,
      { reference: req.reference, bankId: 'mock-bank-pay', amount: req.amount, payerName: 'T Ade' },
      NOW,
    );
    expect(
      port()
        .parseWebhook(again.headers, again.body)
        .map((e) => e.eventId),
    ).toEqual(events.map((e) => e.eventId));
  });

  it('a refusing bank sends failed; a bank that never settles sends executed only', () => {
    const p = port();
    const base = { reference: req.reference, amount: req.amount, payerName: 'T Ade' };
    const failed = mockOpenBankingOutcome(SECRET, { ...base, bankId: 'mock-bank-reject' }, NOW);
    expect(p.parseWebhook(failed.headers, failed.body)).toEqual([
      expect.objectContaining({ type: 'payment.failed', failureReason: 'authorization_failed' }),
    ]);
    const unknown = mockOpenBankingOutcome(SECRET, { ...base, bankId: 'mock-bank-unknown' }, NOW);
    expect(p.parseWebhook(unknown.headers, unknown.body).map((e) => e.type)).toEqual([
      'payment.executed',
    ]);
  });

  it('rejects a wrong signature, a tampered body and an old timestamp', () => {
    const p = port();
    const events = [
      {
        type: 'payment.executed' as const,
        eventId: 'e1',
        providerPaymentId: 'p1',
        reference: req.reference,
      },
    ];
    const wrongKey = signMockOpenBankingWebhook('another-secret-0123456789', events, NOW);
    expect(() => p.parseWebhook(wrongKey.headers, wrongKey.body)).toThrow(
      OpenBankingWebhookSignatureError,
    );
    const good = signMockOpenBankingWebhook(SECRET, events, NOW);
    expect(() => p.parseWebhook(good.headers, good.body.replace('e1', 'e2'))).toThrow(
      OpenBankingWebhookSignatureError,
    );
    const old = signMockOpenBankingWebhook(SECRET, events, NOW - 301);
    expect(() => p.parseWebhook(old.headers, old.body)).toThrow(OpenBankingWebhookSignatureError);
    expect(() => p.parseWebhook({}, good.body)).toThrow(OpenBankingWebhookSignatureError);
  });
});

describe('openBankingPort (EC-ST-14)', () => {
  const config = { mockWebhookSecret: SECRET, mockAuthUrl: undefined };

  it('gives the mock in mock mode, never in production', () => {
    expect(openBankingPort('mock', config, 'preview').provider).toBe(MOCK_OPEN_BANKING_PROVIDER);
    expect(() => openBankingPort('mock', config, 'production')).toThrow(MockInProductionError);
  });

  it('needs a local webhook secret, and has no live adapter yet', () => {
    expect(() => openBankingPort('mock', { ...config, mockWebhookSecret: 'short' })).toThrow();
    expect(() => openBankingPort('live', config, 'preview')).toThrow(/no live open banking/);
  });
});
