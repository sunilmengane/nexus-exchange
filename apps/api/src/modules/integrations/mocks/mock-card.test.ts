// story: C8-02, C8-05 · P11-02 · The mock card acquirer's scenarios (test cards only, no real data).
import { describe, expect, it } from 'vitest';
import { cardPort } from '../card';
import { CardWebhookSignatureError } from '../ports/card';
import {
  mockCard,
  mockCardChallengeOutcome,
  mockCardChargeback,
  mockCardTokenise,
  signMockCardWebhook,
} from './mock-card';

const SECRET = 'local-mock-card-secret-0001';
const NOW = 1_800_000_000_000;
const card = () =>
  mockCard({
    webhookSecret: SECRET,
    challengeUrl: 'http://localhost:3000/mock/card-challenge',
    now: () => NOW,
  });
const tok = (pan: string) =>
  mockCardTokenise({
    pan,
    expMonth: 12,
    expYear: 2030,
    cvc: '123',
    cardholderName: 'Tunde Adebayo',
  });
const gbp = (minor: bigint) => ({ minor, currency: 'GBP' as const });
const pay = (pan: string, reference = 'pi-1') =>
  card().createPayment({
    reference,
    amount: gbp(50300n),
    token: tok(pan),
    storeCard: false,
    returnUrl: 'http://localhost:3000/send/pay/card',
  });

describe('mock card acquirer (P11-02 scenarios)', () => {
  it('tokenises like hosted fields: no card number in the details, a stable fingerprint', async () => {
    const t = tok('4242 4242 4242 4242');
    expect(t).not.toContain('4242424242424242');
    const d = await card().describeToken(t);
    expect(d).toMatchObject({
      brand: 'VISA',
      last4: '4242',
      funding: 'DEBIT',
      cardholderName: 'Tunde Adebayo',
    });
    expect(JSON.stringify(d)).not.toContain('4242424242424242');
    expect((await card().describeToken(tok('4242424242424242')))?.fingerprint).toBe(d?.fingerprint);
    expect(await card().describeToken('tok_other')).toBeNull();
  });

  it('refuses a number that fails the Luhn check or a bad CVC', () => {
    expect(() => tok('4242424242424241')).toThrow();
    expect(() =>
      mockCardTokenise({
        pan: '4242424242424242',
        expMonth: 1,
        expYear: 2030,
        cvc: '1',
        cardholderName: '',
      }),
    ).toThrow();
  });

  it('BR-PI-08: credit and charge test cards are reported as such', async () => {
    expect((await card().describeToken(tok('5555555555554444')))?.funding).toBe('CREDIT');
    expect((await card().describeToken(tok('378282246310005')))?.funding).toBe('CHARGE');
  });

  it('pays at once, challenges, or declines by test card; the same reference gives the same payment id', async () => {
    const a = await pay('4242424242424242');
    expect(a.status).toBe('CAPTURED');
    expect((await pay('4242424242424242')).providerPaymentId).toBe(a.providerPaymentId);
    const c = await pay('4000000000003220');
    expect(c).toMatchObject({ status: 'REQUIRES_ACTION' });
    if (c.status === 'REQUIRES_ACTION') expect(c.redirectUrl).toContain('reference=pi-1');
    expect(await pay('4000000000000002')).toMatchObject({
      status: 'DECLINED',
      declineCode: 'do_not_honour',
    });
    expect(await pay('4000000000009995')).toMatchObject({
      status: 'DECLINED',
      declineCode: 'insufficient_funds',
    });
  });

  it('getPayment knows what this instance created', async () => {
    const port = card();
    await port.createPayment({
      reference: 'pi-9',
      amount: gbp(100n),
      token: tok('4242424242424242'),
      storeCard: true,
      returnUrl: 'http://x',
    });
    expect(await port.getPayment('pi-9')).toBe('CAPTURED');
    expect(await port.getPayment('pi-unknown')).toBe('NOT_FOUND');
  });

  it('refunds, except amounts ending in 13 minor units', async () => {
    expect(
      (await card().refund({ reference: 'rf-1', providerPaymentId: 'p', amount: gbp(50300n) }))
        .status,
    ).toBe('ACCEPTED');
    expect(
      (await card().refund({ reference: 'rf-2', providerPaymentId: 'p', amount: gbp(50313n) }))
        .status,
    ).toBe('REJECTED');
  });
});

describe('mock card webhooks', () => {
  const nowS = NOW / 1000;

  it('parses a signed 3-D Secure outcome and a chargeback, amounts as bigint', () => {
    const passed = mockCardChallengeOutcome(SECRET, 'pi-1', true, nowS);
    expect(card().parseWebhook(passed.headers, passed.body)).toEqual([
      expect.objectContaining({ type: 'payment.captured', reference: 'pi-1' }),
    ]);
    const failed = mockCardChallengeOutcome(SECRET, 'pi-1', false, nowS);
    expect(card().parseWebhook(failed.headers, failed.body)[0]).toMatchObject({
      type: 'payment.declined',
      declineCode: 'authentication_failed',
    });
    const cb = mockCardChargeback(SECRET, 'pi-1', gbp(50300n), nowS);
    expect(card().parseWebhook(cb.headers, cb.body)[0]).toMatchObject({
      type: 'payment.chargeback',
      amount: gbp(50300n),
    });
  });

  it('refuses a wrong secret, a changed body, or an old timestamp', () => {
    const p = card();
    const other = signMockCardWebhook('another-local-secret-0002', [], nowS);
    expect(() => p.parseWebhook(other.headers, other.body)).toThrow(CardWebhookSignatureError);
    const good = mockCardChallengeOutcome(SECRET, 'pi-1', true, nowS);
    expect(() => p.parseWebhook(good.headers, good.body.replace('pi-1', 'pi-2'))).toThrow(
      CardWebhookSignatureError,
    );
    const old = mockCardChallengeOutcome(SECRET, 'pi-1', true, nowS - 600);
    expect(() => p.parseWebhook(old.headers, old.body)).toThrow(CardWebhookSignatureError);
    expect(() => p.parseWebhook({}, good.body)).toThrow(CardWebhookSignatureError);
  });
});

describe('cardPort selection (EC-ST-14)', () => {
  const cfg = { mockWebhookSecret: SECRET, mockChallengeUrl: undefined };
  it('gives the mock only in mock mode, never in production, and needs a mock secret', () => {
    expect(cardPort('mock', cfg, 'preview').provider).toBe('mock-card');
    expect(() => cardPort('mock', cfg, 'production')).toThrow(/production/);
    expect(() =>
      cardPort('mock', { mockWebhookSecret: 'short', mockChallengeUrl: undefined }, 'preview'),
    ).toThrow();
    expect(() => cardPort(undefined, cfg, 'preview')).toThrow(/no live card acquirer/);
  });
});
