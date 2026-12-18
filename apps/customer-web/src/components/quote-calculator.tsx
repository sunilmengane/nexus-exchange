'use client';
// story: C7-01 · screen: W01 (calculator card "How much will they get?")
// The amount the recipient gets is read back from the server's quote, never computed here, and the
// typed amount is parsed only by @nexus/core (CLAUDE.md rule 1).
import { formatMoney, parseAmountInput, type Money } from '@nexus/core';
import { t } from '@nexus/i18n';
import {
  Button,
  Card,
  CardTitle,
  FieldError,
  Label,
  MoneyInput,
  MoneyText,
  RateDisplay,
  Skeleton,
} from '@nexus/ui';
import NextLink from 'next/link';
import { useId, useState } from 'react';
import { useIndicativeQuote } from '../lib/use-indicative-quote';

export function QuoteCalculator({
  initialText,
  remaining,
}: {
  initialText: string;
  /** null when there is no fixed limit (tier 3). */
  remaining: Money | null;
}) {
  const [text, setText] = useState(initialText);
  const [sendMinor, setSendMinor] = useState(() => parseAmountInput(initialText, 'GBP'));
  const id = useId();
  const quote = useIndicativeQuote(sendMinor);

  const overLimit = remaining !== null && sendMinor !== null && sendMinor > remaining.minor;
  const hasAmount = sendMinor !== null && sendMinor > 0n;
  const data = hasAmount ? quote.data : undefined;

  return (
    <Card aria-labelledby={`${id}-title`}>
      <CardTitle id={`${id}-title`} className="mb-3 text-base">
        {t('home.calculator.title')}
      </CardTitle>

      <Label htmlFor={`${id}-send`}>{t('quote.youSend')}</Label>
      <MoneyInput
        id={`${id}-send`}
        currency="GBP"
        symbol="£"
        value={text}
        invalidMessage={t('quote.amountInvalid')}
        onValueChange={(next, minor) => {
          setText(next);
          setSendMinor(minor);
        }}
      />
      {overLimit ? (
        <FieldError>
          {t('home.calculator.overLimit', { amount: formatMoney(remaining) })}
        </FieldError>
      ) : null}

      <p id={`${id}-get`} className="text-muted-foreground mt-3 mb-1.5 text-[12.5px] font-semibold">
        {t('quote.theyGet')}
      </p>
      <output
        aria-labelledby={`${id}-get`}
        aria-live="polite"
        aria-busy={quote.isFetching}
        className="bg-tone-success-bg/60 text-tone-success-fg flex h-14 items-center justify-between rounded-[10px] border px-3 text-xl font-bold"
      >
        {data ? (
          <MoneyText
            minor={data.receive.minor}
            currency="NGN"
            className={quote.isFetching ? 'opacity-60' : undefined}
          />
        ) : hasAmount && quote.isFetching ? (
          <Skeleton className="h-6 w-40" />
        ) : (
          <span className="text-muted-foreground text-base font-semibold" aria-hidden="true">
            —
          </span>
        )}
        <span className="text-muted-foreground text-sm font-semibold">NGN</span>
      </output>

      {quote.isError && hasAmount ? (
        <div role="alert" className="text-destructive mt-2 flex items-center gap-2 text-[12.5px]">
          {t('home.calculator.quoteFailed')}
          <Button size="sm" variant="outline" onClick={() => void quote.refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      ) : data ? (
        <p className="text-muted-foreground mt-2 text-[12.5px]">
          <RateDisplay rate={data.rateDisplay} decimals={displayDecimals(data.rateDisplay)}>
            {(rate) => t('quote.rateLine', { from: 'GBP', rate, to: 'NGN' })}
          </RateDisplay>
          {' · '}
          {t('home.calculator.feeLine', { fee: formatMoney(data.fee) })}
          {' · '}
          {data.deliveryEstimate.text}
        </p>
      ) : null}
      {hasAmount && !overLimit ? (
        <Button asChild size="lg" className="mt-3 w-full">
          <NextLink href={`/send?amount=${encodeURIComponent(text.trim())}`}>
            {t('home.calculator.send')}
          </NextLink>
        </Button>
      ) : null}
    </Card>
  );
}

/** The server already cut rateDisplay to the pair's display decimals; show exactly those. */
function displayDecimals(rateDisplay: string): number {
  return rateDisplay.split('.')[1]?.length ?? 0;
}
