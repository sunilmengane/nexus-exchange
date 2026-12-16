'use client';
// story: C7-01, C7-03, C7-06, C7-07 · screen: W02 (docs/mockups/screens/W02-send-money.png)
// One page: recipient, amount + reason, payment method, and a summary that shows everything BR-TX-01
// requires before payment. While editing, the quote is indicative and refreshes (BR-QT-01);
// "Confirm and pay" creates the transfer with an Idempotency-Key and locks the rate (rule 8).
import { zodResolver } from '@hookform/resolvers/zod';
import { formatMoney, parseAmountInput, type Money } from '@nexus/core';
import { t, type MessageKey } from '@nexus/i18n';
import {
  Card,
  FieldError,
  FieldHint,
  InitialsAvatar,
  Input,
  Label,
  MoneyInput,
  MoneyText,
  Select,
  Skeleton,
} from '@nexus/ui';
import { Building2, CreditCard, Wallet as WalletIcon } from 'lucide-react';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import type {
  Corridor,
  CreatedTransfer,
  PayInMethod,
  Purpose,
  Recipient,
} from '../../lib/api/schemas';
import { buildSendFormSchema, emptySendForm, type SendFormValues } from '../../lib/send/send-form';
import {
  idempotencyKeyFor,
  postTransfer,
  TransferRequestError,
} from '../../lib/send/transfers-client';
import { useIndicativeQuote } from '../../lib/use-indicative-quote';
import { ChoiceCard } from './choice-card';
import { SendSummary } from './send-summary';

const QUOTE_REFRESH_MS = 30_000; // BR-QT-01

const PURPOSE_LABEL: Record<Purpose, MessageKey> = {
  FAMILY_SUPPORT: 'send.purpose.FAMILY_SUPPORT',
  EDUCATION: 'send.purpose.EDUCATION',
  MEDICAL: 'send.purpose.MEDICAL',
  PROPERTY: 'send.purpose.PROPERTY',
  BUSINESS_INVOICE: 'send.purpose.BUSINESS_INVOICE',
  SAVINGS: 'send.purpose.SAVINGS',
  GIFT: 'send.purpose.GIFT',
  OTHER: 'send.purpose.OTHER',
};

const PAY_IN_COPY: Record<
  PayInMethod,
  { icon: ReactNode; title: 'send.method.bank' | 'send.method.card' | 'send.method.wallet' }
> = {
  OPEN_BANKING: { icon: <Building2 />, title: 'send.method.bank' },
  CARD: { icon: <CreditCard />, title: 'send.method.card' },
  WALLET: { icon: <WalletIcon />, title: 'send.method.wallet' },
};

export interface SendMoneyFormProps {
  recipients: readonly Recipient[];
  corridor: Corridor;
  /** null when there is no fixed limit (tier 3). */
  remaining: Money | null;
  walletBalance: Money | null;
  disclosure: string;
  prefill: Partial<SendFormValues>;
}

function StepHeading({ n, id, children }: { n: number; id: string; children: ReactNode }) {
  return (
    <legend id={id} className="mb-3 flex items-center gap-2.5 text-base font-semibold">
      <span
        aria-hidden="true"
        className="bg-tone-info-bg text-tone-info-fg grid size-6 place-items-center rounded-full text-xs font-bold"
      >
        {n}
      </span>
      {children}
    </legend>
  );
}

export function SendMoneyForm({
  recipients,
  corridor,
  remaining,
  walletBalance,
  disclosure,
  prefill,
}: SendMoneyFormProps) {
  const schema = useMemo(() => buildSendFormSchema({ remaining }), [remaining]);
  const { control, register, handleSubmit, setError, formState } = useForm<SendFormValues>({
    resolver: zodResolver(schema),
    // Card is preselected where the corridor offers it (demo scope, C8-02).
    defaultValues: emptySendForm({
      ...(corridor.payInMethods.includes('CARD') ? { payInMethod: 'CARD' } : {}),
      ...prefill,
    }),
    mode: 'onTouched',
  });
  const values = useWatch({ control });
  const sendMinor = parseAmountInput(values.amountText ?? '', 'GBP');
  const quote = useIndicativeQuote(sendMinor !== null && sendMinor > 0n ? sendMinor : null, {
    refreshMs: QUOTE_REFRESH_MS,
  });
  const recipient = recipients.find((r) => r.id === values.recipientId);
  const keyMemo = useRef<{ body: string; key: string } | null>(null);
  const [created, setCreated] = useState<{ transfer: CreatedTransfer; method: PayInMethod } | null>(
    null,
  );
  const [submitError, setSubmitError] = useState<string | null>(null);
  const data = sendMinor !== null && sendMinor > 0n ? quote.data : undefined;
  const firstName = recipient?.name.split(/\s+/)[0];

  async function onSubmit(form: SendFormValues) {
    setSubmitError(null);
    if (!data || form.purpose === '' || form.payInMethod === '') return;
    if (
      form.payInMethod === 'WALLET' &&
      (walletBalance === null || walletBalance.minor < data.total.minor)
    ) {
      setError('payInMethod', { message: t('send.error.walletShort') });
      return;
    }
    const request = {
      indicativeQuoteId: data.id,
      recipientId: form.recipientId,
      purpose: form.purpose as Purpose,
      payInMethod: form.payInMethod,
      ...(form.purpose === 'OTHER' ? { purposeDetail: form.purposeDetail.trim() } : {}),
      ...(form.reference.trim() ? { reference: form.reference.trim() } : {}),
    };
    try {
      const transfer = await postTransfer(request, idempotencyKeyFor(keyMemo, request));
      setCreated({ transfer, method: form.payInMethod });
    } catch (error) {
      const code = error instanceof TransferRequestError ? error.code : 'UNKNOWN';
      if (code === 'QUOTE_EXPIRED' || code === 'NOT_FOUND') void quote.refetch();
      setSubmitError(
        code === 'QUOTE_EXPIRED'
          ? t('send.error.quoteExpired')
          : code === 'RECIPIENT_NOT_READY'
            ? t('send.error.recipientNotReady')
            : code === 'LIMIT_EXCEEDED' && remaining
              ? t('home.calculator.overLimit', { amount: formatMoney(remaining) })
              : t('state.error.body'),
      );
    }
  }

  const locked = created !== null;

  return (
    <form
      onSubmit={handleSubmit(onSubmit)}
      noValidate
      className="grid items-start gap-4 min-[1100px]:grid-cols-[minmax(0,1fr)_380px]"
    >
      <div className="flex flex-col gap-3.5">
        <Card>
          <fieldset
            aria-describedby={formState.errors.recipientId ? 'recipient-error' : undefined}
            disabled={locked}
          >
            <StepHeading n={1} id="step-recipient">
              {t('send.step.recipient')}
            </StepHeading>
            <div className="grid gap-2.5 min-[700px]:grid-cols-2 min-[1300px]:grid-cols-3">
              {recipients.map((r) => (
                <ChoiceCard
                  key={r.id}
                  value={r.id}
                  {...register('recipientId')}
                  leading={<InitialsAvatar name={r.name} tone="info" />}
                  title={r.name}
                  detail={t('send.recipient.bankLine', { bank: r.bankName, last4: r.accountLast4 })}
                />
              ))}
            </div>
            {formState.errors.recipientId ? (
              <FieldError id="recipient-error">{formState.errors.recipientId.message}</FieldError>
            ) : null}
          </fieldset>
        </Card>

        <Card>
          <fieldset disabled={locked}>
            <StepHeading n={2} id="step-amount">
              {t('send.step.amount')}
            </StepHeading>
            <div className="grid gap-3 min-[700px]:grid-cols-2">
              <div>
                <Label htmlFor="send-amount">{t('quote.youSend')}</Label>
                <Controller
                  control={control}
                  name="amountText"
                  render={({ field, fieldState }) => (
                    <MoneyInput
                      id="send-amount"
                      currency="GBP"
                      symbol="£"
                      value={field.value}
                      onBlur={field.onBlur}
                      name={field.name}
                      aria-invalid={fieldState.invalid || undefined}
                      aria-describedby={
                        formState.errors.amountText ? 'send-amount-error' : 'send-amount-hint'
                      }
                      onValueChange={(text) => field.onChange(text)}
                    />
                  )}
                />
                {formState.errors.amountText ? (
                  <FieldError id="send-amount-error">
                    {formState.errors.amountText.message}
                  </FieldError>
                ) : (
                  <FieldHint id="send-amount-hint">
                    {remaining
                      ? t('send.amount.remaining', { amount: formatMoney(remaining) })
                      : null}
                  </FieldHint>
                )}
              </div>
              <div>
                <p
                  id="they-get"
                  className="text-muted-foreground mb-1.5 text-[12.5px] font-semibold"
                >
                  {firstName
                    ? t('send.amount.recipientGets', { name: firstName })
                    : t('quote.theyGet')}
                </p>
                <output
                  aria-labelledby="they-get"
                  aria-live="polite"
                  aria-busy={quote.isFetching}
                  className="bg-tone-success-bg/60 text-tone-success-fg flex h-14 items-center justify-between rounded-[10px] border px-3 text-xl font-bold"
                >
                  {data ? (
                    <MoneyText minor={data.receive.minor} currency="NGN" />
                  ) : quote.isFetching ? (
                    <Skeleton className="h-6 w-40" />
                  ) : (
                    <span aria-hidden="true">—</span>
                  )}
                  <span className="text-muted-foreground text-sm font-semibold">NGN</span>
                </output>
              </div>
            </div>

            <div className="mt-4 grid gap-3 min-[700px]:grid-cols-2">
              <div>
                <Label htmlFor="purpose">{t('send.purpose.label')}</Label>
                <Select
                  id="purpose"
                  aria-invalid={formState.errors.purpose ? true : undefined}
                  {...register('purpose')}
                >
                  <option value="">{t('send.purpose.choose')}</option>
                  {corridor.purposes.map((p) => (
                    <option key={p} value={p}>
                      {t(PURPOSE_LABEL[p])}
                    </option>
                  ))}
                </Select>
                {formState.errors.purpose ? (
                  <FieldError>{formState.errors.purpose.message}</FieldError>
                ) : null}
              </div>
              <div>
                <Label htmlFor="reference">{t('send.reference.label')}</Label>
                <Input
                  id="reference"
                  maxLength={18}
                  autoComplete="off"
                  {...register('reference')}
                />
                {formState.errors.reference ? (
                  <FieldError>{formState.errors.reference.message}</FieldError>
                ) : (
                  <FieldHint>{t('send.reference.hint')}</FieldHint>
                )}
              </div>
              {values.purpose === 'OTHER' ? (
                <div className="min-[700px]:col-span-2">
                  <Label htmlFor="purpose-detail">{t('send.purpose.detailLabel')}</Label>
                  <Input id="purpose-detail" maxLength={140} {...register('purposeDetail')} />
                  {formState.errors.purposeDetail ? (
                    <FieldError>{formState.errors.purposeDetail.message}</FieldError>
                  ) : null}
                </div>
              ) : null}
            </div>
          </fieldset>
        </Card>

        <Card>
          <fieldset
            disabled={locked}
            aria-describedby={formState.errors.payInMethod ? 'method-error' : undefined}
          >
            <StepHeading n={3} id="step-method">
              {t('send.step.method')}
            </StepHeading>
            <div className="grid gap-2.5 min-[700px]:grid-cols-2 min-[1300px]:grid-cols-3">
              {corridor.payInMethods.map((m) => (
                <ChoiceCard
                  key={m}
                  value={m}
                  {...register('payInMethod')}
                  disabled={m === 'WALLET' && walletBalance === null}
                  leading={
                    <span
                      className="bg-tone-info-bg text-tone-info-fg grid size-9 place-items-center rounded-lg [&_svg]:size-[18px]"
                      aria-hidden="true"
                    >
                      {PAY_IN_COPY[m].icon}
                    </span>
                  }
                  title={t(PAY_IN_COPY[m].title)}
                  detail={
                    m === 'WALLET'
                      ? walletBalance
                        ? t('send.method.walletDetail', { amount: formatMoney(walletBalance) })
                        : t('send.method.walletNone')
                      : t(m === 'CARD' ? 'send.method.cardDetail' : 'send.method.bankDetail')
                  }
                />
              ))}
            </div>
            {formState.errors.payInMethod ? (
              <FieldError id="method-error">{formState.errors.payInMethod.message}</FieldError>
            ) : null}
          </fieldset>
        </Card>
      </div>

      <SendSummary
        quote={data}
        recipient={recipient}
        created={created}
        onStartAgain={() => setCreated(null)}
        submitError={submitError}
        submitting={formState.isSubmitting}
        disclosure={disclosure}
      />
    </form>
  );
}
