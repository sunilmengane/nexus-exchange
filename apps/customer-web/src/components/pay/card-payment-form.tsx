'use client';
// story: C8-02, C8-04, C8-05, C8-06 · screens W06, M24, M25 · BR-PI-03, BR-PI-07..10 · rules 5, 12, 14
// Pay by card. The card fields stand in for the acquirer's hosted fields (SAQ A): with the mock
// acquirer they post to its tokeniser, a live acquirer's own iframe replaces them; the card number
// never reaches our API. Saved cards are offered first (C8-02). The fee line says "None" and the
// total is the transfer's, the same as paying by bank (BR-PI-07). Credit cards are refused before
// 3-D Secure (BR-PI-08). A 3-D Secure challenge sends the browser to the bank page; a decline shows
// M25 with nothing taken; three declines pause the card for 24 h (BR-PI-10). A taken or unanswered
// payment shows no second Pay button (EC-PI-08): once the server has answered, the transfer's page
// follows it; with no answer at all the customer stays here.
import { formatMoney, toMinor } from '@nexus/core';
import { t, type MessageKey } from '@nexus/i18n';
import { Alert, Button, Card, Input, Label, MoneyText } from '@nexus/ui';
import { StepUpForm } from '@nexus/web-auth/step-up';
import { Check, CreditCard, Lock } from 'lucide-react';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { SavedCard } from '../../lib/api/cards-source';
import {
  PayError,
  parseExpiry,
  payByCard,
  topUpByCard,
  removeCard,
  tokeniseCard,
  type CardChoice,
} from '../../lib/pay/card-client';
import { verifyStepUpCode } from '../../lib/step-up/client';
import { CardDeclined, brandName } from './card-declined';

type Phase =
  | { kind: 'form' }
  | { kind: 'paying' }
  // P1-03 (OQ-72): the API asked for a code that was emailed to the customer before it takes the money.
  | { kind: 'stepUp'; challengeId: string }
  | { kind: 'done'; status: 'CAPTURED' | 'PROCESSING' }
  | {
      kind: 'declined';
      card: { brand: string; last4: string } | null;
      blockedUntil: string | null;
    };

interface Props {
  /** The transfer being paid; ignored when topUpCurrency is set. */
  transferId: string;
  /** C9-02: set to add totalMinor to this wallet instead of paying a transfer (free, C9-08). */
  topUpCurrency?: 'GBP';
  /** Total to pay in GBP minor units (string, rule 1): the transfer's, never a card-specific price. */
  totalMinor: string;
  recipientName: string;
  savedCards: SavedCard[];
  defaultName: string;
  doneHref: string;
}

const NEW = 'new';

/** True unless the server definitely refused: network or abort, any 5xx, no readable code, or the
 *  first request with this key still running. */
function outcomeUnknown(error: unknown): boolean {
  if (!(error instanceof PayError)) return true;
  return error.status >= 500 || ['UNKNOWN', 'IDEMPOTENCY_KEY_IN_USE'].includes(error.code);
}

const PAY_ERROR: Partial<Record<string, MessageKey>> = {
  PAYMENT_METHOD_UNAVAILABLE: 'card.error.debitOnly',
  // Already paid, being paid or cancelled: the generic "nothing has been taken" would mislead.
  INVALID_STATE_TRANSITION: 'card.error.notPayable',
  QUOTE_EXPIRED: 'quote.lockExpired',
  // C9-02 (BR-WL-11): a top-up past the wallet cap is refused before any payment.
  WALLET_CAP_EXCEEDED: 'topUp.error.cap',
};

export function CardPaymentForm(props: Props) {
  const router = useRouter();
  const [cards, setCards] = useState(props.savedCards);
  const [choice, setChoice] = useState<string>(props.savedCards[0]?.id ?? NEW);
  const [pan, setPan] = useState('');
  const [expiry, setExpiry] = useState('');
  const [cvc, setCvc] = useState('');
  const [name, setName] = useState(props.defaultName);
  const [save, setSave] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<'pan' | 'expiry' | 'cvc' | 'name', string>>>(
    {},
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [rateExpired, setRateExpired] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: 'form' });
  // Rule 5: one Idempotency-Key per payment attempt; a retried tap reuses it.
  const attempt = useRef<{ body: string; key: string } | null>(null);
  // The payment that is waiting for the step-up code: repeated with the same key and the token.
  const pending = useRef<{
    card: CardChoice;
    shown: { brand: string; last4: string } | null;
  } | null>(null);

  const keyFor = (body: unknown) => {
    const text = JSON.stringify(body);
    if (attempt.current?.body !== text) attempt.current = { body: text, key: crypto.randomUUID() };
    return attempt.current.key;
  };

  function validate(): { month: number; year: number } | null {
    const next: typeof errors = {};
    const digits = pan.replace(/\s+/g, '');
    if (!/^\d{12,19}$/.test(digits)) next.pan = t('card.error.number');
    const exp = parseExpiry(expiry);
    if (!exp) next.expiry = t('card.error.expiry');
    else {
      const now = new Date();
      if (
        exp.year < now.getUTCFullYear() ||
        (exp.year === now.getUTCFullYear() && exp.month < now.getUTCMonth() + 1)
      ) {
        next.expiry = t('card.error.expired');
      }
    }
    if (!/^\d{3,4}$/.test(cvc)) next.cvc = t('card.error.cvc');
    if (!name.trim()) next.name = t('card.error.name');
    setErrors(next);
    return Object.keys(next).length === 0 ? exp : null;
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    setRateExpired(false);
    const saved = cards.find((c) => c.id === choice);
    let card: CardChoice;
    let shown: { brand: string; last4: string } | null = saved ?? null;
    if (saved) {
      card = { cardId: saved.id };
    } else {
      const exp = validate();
      if (!exp) return;
      setPhase({ kind: 'paying' });
      try {
        const token = await tokeniseCard({
          pan: pan.replace(/\s+/g, ''),
          expMonth: exp.month,
          expYear: exp.year,
          cvc,
          cardholderName: name.trim(),
        });
        card = { token, save };
        shown = { brand: brandOf(pan), last4: pan.replace(/\s+/g, '').slice(-4) };
      } catch {
        setPhase({ kind: 'form' });
        setErrors({ pan: t('card.error.number') });
        return;
      }
    }
    await submitPayment(card, shown);
  }

  /** Sends the payment; `stepUpToken` is set on the one repeat after the customer entered the code. */
  async function submitPayment(
    card: CardChoice,
    shown: { brand: string; last4: string } | null,
    stepUpToken?: string,
  ) {
    setPhase({ kind: 'paying' });
    const returnUrl = new URL(props.doneHref, window.location.origin).toString();
    try {
      const outcome = props.topUpCurrency
        ? await topUpByCard(
            props.topUpCurrency,
            props.totalMinor,
            card,
            returnUrl,
            keyFor(card),
            stepUpToken,
          )
        : await payByCard(props.transferId, card, returnUrl, keyFor(card), stepUpToken);
      if (outcome.status === 'REQUIRES_ACTION' && outcome.redirectUrl) {
        window.location.assign(outcome.redirectUrl);
        return;
      }
      setPhase({
        kind: 'done',
        status: outcome.status === 'CAPTURED' ? 'CAPTURED' : 'PROCESSING',
      });
      // C11-02: the server knows of this payment, so follow it on the transfer's own page.
      router.push(props.doneHref);
    } catch (error) {
      // No clear answer: the money may have been taken, so never "nothing has been taken" and no
      // second Pay button.
      if (outcomeUnknown(error)) {
        setPhase({ kind: 'done', status: 'PROCESSING' });
        return;
      }
      const code = error instanceof PayError ? error.code : 'UNKNOWN';
      if (code === 'STEP_UP_REQUIRED' && error instanceof PayError && error.challengeId) {
        pending.current = { card, shown };
        setPhase({ kind: 'stepUp', challengeId: error.challengeId });
        return;
      }
      if (code === 'CARD_DECLINED' || code === 'CARD_TEMPORARILY_BLOCKED') {
        setPhase({
          kind: 'declined',
          card: shown,
          blockedUntil: error instanceof PayError ? error.retryAfter : null,
        });
        return;
      }
      setPhase({ kind: 'form' });
      setFormError(t(PAY_ERROR[code] ?? 'card.error.generic'));
      setRateExpired(code === 'QUOTE_EXPIRED');
    }
  }

  async function onRemove(id: string) {
    await removeCard(id).catch(() => undefined);
    const rest = cards.filter((c) => c.id !== id);
    setCards(rest);
    if (choice === id) setChoice(rest[0]?.id ?? NEW);
  }

  if (phase.kind === 'done') {
    return (
      <Card className="max-w-[480px]" aria-live="polite">
        <Alert tone={phase.status === 'CAPTURED' ? 'success' : 'info'}>
          <span>
            {phase.status === 'CAPTURED'
              ? t('transfer.status.paymentReceived')
              : t('card.error.processing')}
          </span>
        </Alert>
        {/* Not while the answer is open: a second transfer could mean paying twice. */}
        {phase.status === 'CAPTURED' ? (
          <Button asChild variant="outline" className="mt-4">
            <NextLink href="/send">{t('send.locked.startAgain')}</NextLink>
          </Button>
        ) : null}
      </Card>
    );
  }

  if (phase.kind === 'stepUp') {
    const { challengeId } = phase;
    const waiting = pending.current;
    return (
      <StepUpForm
        verify={(code) => verifyStepUpCode(challengeId, code)}
        onVerified={(token) => {
          if (waiting) void submitPayment(waiting.card, waiting.shown, token);
        }}
        onRestart={() => {
          if (waiting) void submitPayment(waiting.card, waiting.shown);
        }}
        onCancel={() => setPhase({ kind: 'form' })}
      />
    );
  }

  if (phase.kind === 'declined') {
    return (
      <CardDeclined
        card={phase.card}
        blockedUntil={phase.blockedUntil}
        onTryAnother={() => {
          attempt.current = null;
          setPan('');
          setCvc('');
          setExpiry('');
          setChoice(NEW);
          setPhase({ kind: 'form' });
        }}
      />
    );
  }

  const paying = phase.kind === 'paying';
  const newCard = choice === NEW;

  return (
    <form onSubmit={onSubmit} noValidate className="grid gap-4 min-[1100px]:grid-cols-[1fr_380px]">
      <Card>
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-[17px] font-semibold">{t('card.details')}</h2>
          <span className="bg-muted text-muted-foreground flex items-center gap-1.5 rounded-full px-3 py-1 text-[13px] font-medium">
            <Lock className="size-3.5" aria-hidden="true" />
            {t('card.secured')}
          </span>
        </div>

        {cards.length > 0 ? (
          <fieldset className="mb-4">
            <legend className="mb-2 text-[14px] font-semibold">{t('card.saved.title')}</legend>
            <div className="flex flex-col gap-2">
              {cards.map((c) => (
                <div
                  key={c.id}
                  className="border-border flex items-center gap-3 rounded-xl border px-3 py-2.5"
                >
                  <input
                    type="radio"
                    id={`card-${c.id}`}
                    name="card"
                    value={c.id}
                    checked={choice === c.id}
                    onChange={() => setChoice(c.id)}
                  />
                  <Label htmlFor={`card-${c.id}`} className="flex flex-1 items-center gap-2">
                    <CreditCard className="text-muted-foreground size-4" aria-hidden="true" />
                    <span>
                      {t('card.saved.option', { brand: brandName(c.brand), last4: c.last4 })}
                    </span>
                    <span className="text-muted-foreground text-[13px]">
                      {t('card.saved.expires', {
                        month: String(c.expMonth).padStart(2, '0'),
                        year: String(c.expYear).slice(-2),
                      })}
                    </span>
                  </Label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label={t('card.saved.removeLabel', { last4: c.last4 })}
                    onClick={() => onRemove(c.id)}
                  >
                    {t('card.saved.remove')}
                  </Button>
                </div>
              ))}
              <div className="border-border flex items-center gap-3 rounded-xl border px-3 py-2.5">
                <input
                  type="radio"
                  id="card-new"
                  name="card"
                  value={NEW}
                  checked={newCard}
                  onChange={() => setChoice(NEW)}
                />
                <Label htmlFor="card-new">{t('card.saved.new')}</Label>
              </div>
            </div>
          </fieldset>
        ) : null}

        {newCard ? (
          <>
            <div
              className="border-border flex flex-col gap-3 rounded-xl border border-dashed p-4"
              data-testid="hosted-fields"
            >
              <Field id="pan" label={t('card.number')} error={errors.pan}>
                <Input
                  id="pan"
                  inputMode="numeric"
                  autoComplete="cc-number"
                  placeholder={t('card.numberPlaceholder')}
                  value={pan}
                  onChange={(e) => setPan(e.target.value)}
                  aria-invalid={Boolean(errors.pan)}
                  aria-describedby={errors.pan ? 'pan-error' : undefined}
                />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field id="expiry" label={t('card.expiry')} error={errors.expiry}>
                  <Input
                    id="expiry"
                    inputMode="numeric"
                    autoComplete="cc-exp"
                    placeholder={t('card.expiryPlaceholder')}
                    value={expiry}
                    onChange={(e) => setExpiry(e.target.value)}
                    aria-invalid={Boolean(errors.expiry)}
                    aria-describedby={errors.expiry ? 'expiry-error' : undefined}
                  />
                </Field>
                <Field id="cvc" label={t('card.cvc')} error={errors.cvc}>
                  <Input
                    id="cvc"
                    inputMode="numeric"
                    autoComplete="cc-csc"
                    placeholder={t('card.cvcPlaceholder')}
                    value={cvc}
                    onChange={(e) => setCvc(e.target.value)}
                    aria-invalid={Boolean(errors.cvc)}
                    aria-describedby={errors.cvc ? 'cvc-error' : undefined}
                  />
                </Field>
              </div>
              <Field id="name" label={t('card.name')} error={errors.name}>
                <Input
                  id="name"
                  autoComplete="cc-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  aria-invalid={Boolean(errors.name)}
                  aria-describedby={errors.name ? 'name-error' : undefined}
                />
              </Field>
            </div>
            <label className="mt-4 flex items-center gap-2.5 text-[15px]">
              <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
              {t('card.save')}
            </label>
          </>
        ) : (
          <p className="text-muted-foreground text-[14px]">{t('card.saved.cvcHint')}</p>
        )}
      </Card>

      <Card className="min-[1100px]:sticky min-[1100px]:top-20 self-start">
        <h2 className="text-muted-foreground text-[13px]">{t('card.youPay')}</h2>
        <p className="my-1 text-[34px] leading-tight font-bold tracking-tight">
          <MoneyText minor={props.totalMinor} currency="GBP" />
        </p>
        <dl className="divide-border my-3 divide-y text-[14px]">
          <div className="flex justify-between py-2.5">
            <dt className="text-muted-foreground">
              {props.topUpCurrency ? t('topUp.amount') : t('card.transferAndFee')}
            </dt>
            <dd className="font-semibold">
              <MoneyText minor={props.totalMinor} currency="GBP" />
            </dd>
          </div>
          <div className="flex justify-between py-2.5">
            <dt className="text-muted-foreground">{t('card.fee')}</dt>
            <dd className="text-tone-success-fg font-semibold">{t('card.feeNone')}</dd>
          </div>
        </dl>
        <Alert tone="success" className="mb-3">
          <Check aria-hidden="true" />
          <span>{t('card.noFee')}</span>
        </Alert>
        {formError ? (
          <Alert tone="danger" className="mb-3" role="alert">
            <span>{formError}</span>
            {rateExpired ? (
              <NextLink href="/send" className="ml-1 font-semibold underline">
                {t('send.locked.newQuote')}
              </NextLink>
            ) : null}
          </Alert>
        ) : null}
        <Button type="submit" size="lg" className="w-full" disabled={paying}>
          <Lock aria-hidden="true" />
          {paying
            ? t('card.paying')
            : t('card.pay', {
                amount: formatMoney({ minor: toMinor(props.totalMinor), currency: 'GBP' }),
              })}
        </Button>
        <p className="text-muted-foreground mt-3 text-[13px]">{t('card.footnote')}</p>
      </Card>
    </form>
  );
}

function Field({
  id,
  label,
  error,
  children,
}: {
  id: string;
  label: string;
  error: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-tone-danger-fg text-[13px]">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** For the declined screen only: the brand from the first digits, as typed. */
function brandOf(pan: string): string {
  const d = pan.replace(/\s+/g, '');
  if (d.startsWith('4')) return 'VISA';
  if (/^(5[1-5]|2[2-7])/.test(d)) return 'MASTERCARD';
  return 'CARD';
}
