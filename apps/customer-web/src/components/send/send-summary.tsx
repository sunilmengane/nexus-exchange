// story: C7-07 · screen: W02 summary panel. Before payment it shows everything BR-TX-01 requires
// (amount sent, fee, total, rate, amount received, delivery estimate, recipient, G-01 disclosure)
// plus the C7-07 scam warning; once confirmed it hands over to the LockedPanel.
import { formatMoney } from '@nexus/core';
import { t } from '@nexus/i18n';
import { Alert, Button, Card, MoneyText, QuoteBreakdown, RateDisplay } from '@nexus/ui';
import { ShieldAlert, Zap } from 'lucide-react';
import type { CreatedTransfer, PayInMethod, Quote, Recipient } from '../../lib/api/schemas';
import { LockedPanel } from './locked-panel';

export function SendSummary({
  quote,
  recipient,
  created,
  onStartAgain,
  submitError,
  submitting,
  disclosure,
}: {
  quote: Quote | undefined;
  recipient: Recipient | undefined;
  created: { transfer: CreatedTransfer; method: PayInMethod } | null;
  onStartAgain: () => void;
  submitError: string | null;
  submitting: boolean;
  disclosure: string;
}) {
  const firstName = recipient?.name.split(/\s+/)[0];

  return (
    <Card className="min-[1100px]:sticky min-[1100px]:top-20" aria-labelledby="summary-title">
      <h2 id="summary-title" className="text-muted-foreground text-[13px]">
        {firstName ? t('send.summary.getsExactly', { name: firstName }) : t('quote.theyGet')}
      </h2>
      <p className="text-tone-success-fg my-1 text-[34px] leading-tight font-bold tracking-tight">
        {quote ? <MoneyText minor={quote.receive.minor} currency="NGN" /> : '—'}
      </p>
      {quote ? (
        <p className="text-muted-foreground mb-3 flex items-center gap-1.5 text-[13px]">
          <Zap className="text-warning size-4" aria-hidden="true" />
          {quote.deliveryEstimate.text}
        </p>
      ) : null}

      {quote ? (
        <QuoteBreakdown
          rows={[
            {
              id: 'to',
              label: t('send.summary.to'),
              value: recipient ? `${recipient.name} (${recipient.country})` : '—',
            },
            {
              id: 'send',
              label: t('quote.youSend'),
              value: <MoneyText minor={quote.send.minor} currency="GBP" />,
            },
            {
              id: 'fee',
              label: t('quote.fee'),
              value: <MoneyText minor={quote.fee.minor} currency="GBP" />,
            },
            {
              id: 'rate',
              label: t('quote.rate'),
              value: (
                <RateDisplay
                  rate={quote.rateDisplay}
                  decimals={quote.rateDisplay.split('.')[1]?.length ?? 0}
                >
                  {(r) => t('quote.rateLine', { from: 'GBP', rate: r, to: 'NGN' })}
                </RateDisplay>
              ),
            },
          ]}
          totalLabel={t('quote.totalToPay')}
          totalValue={<MoneyText minor={quote.total.minor} currency="GBP" />}
        />
      ) : (
        <p className="text-muted-foreground text-[13px]">{t('send.summary.enterAmount')}</p>
      )}

      <div className="mt-4 flex flex-col gap-3">
        {created ? (
          <LockedPanel
            transfer={created.transfer}
            payInMethod={created.method}
            onStartAgain={onStartAgain}
          />
        ) : (
          <>
            {quote ? (
              <p className="text-muted-foreground text-xs">{t('send.summary.rateRefreshes')}</p>
            ) : null}
            <Alert tone="warning">
              <ShieldAlert aria-hidden="true" />
              <p>{t('send.summary.scamWarning')}</p>
            </Alert>
            {submitError ? <Alert tone="danger">{submitError}</Alert> : null}
            <Button type="submit" size="lg" disabled={submitting || !quote}>
              {quote
                ? t('send.summary.confirmAndPay', { amount: formatMoney(quote.total) })
                : t('send.summary.confirm')}
            </Button>
          </>
        )}
        <p className="text-muted-foreground text-xs">{disclosure}</p>
      </div>
    </Card>
  );
}
