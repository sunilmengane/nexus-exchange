// story: C11-02, C11-03, C14-01 · screens M15, M16 (docs/mockups/screens/M15-track.png, M16-delivered.png)
// One transfer: what the recipient gets, when it is expected, the stages of the delivery and what
// was sent, the fee and the rate (BR-TX-01). Customer labels only (rule 12). Once delivered it links
// to the receipt (C11-03, M16).
import { formatMoney, formatRate } from '@nexus/core';
import { formatDateTime, t, type MessageKey } from '@nexus/i18n';
import { Button, Card, cn, MoneyText, StatusChip } from '@nexus/ui';
import { Check, FileText } from 'lucide-react';
import NextLink from 'next/link';
import type { ReactNode } from 'react';
import type { TransferDetail } from '../../lib/api/schemas';
import { formatWhen } from '../../lib/format';
import { statusText } from '../../lib/status';
import { stagesOf, type Stage, type StageView } from '../../lib/transfers/stages';
import { TransferActions } from './transfer-actions';

/** [title once done, title before]: a title must not claim what has not happened yet. */
const STAGE_LABEL: Record<Exclude<Stage, 'sending'>, readonly [MessageKey, MessageKey]> = {
  setUp: ['track.stage.setUp', 'track.stage.setUp'],
  payment: ['track.stage.payment', 'track.stage.paymentPending'],
  checks: ['track.stage.checks', 'track.stage.checksPending'],
  converted: ['track.stage.converted', 'track.stage.convertedPending'],
  delivered: ['track.stage.delivered', 'track.stage.deliveredPending'],
};

const STATE_LABEL: Record<StageView['state'], MessageKey> = {
  done: 'track.state.done',
  current: 'track.state.current',
  upcoming: 'track.state.upcoming',
};

/** Labels where "In progress" would mislead: the stage in hand shows the status itself. */
const SHOWS_STATUS: readonly string[] = ['waitingForPayment', 'paymentProcessing', 'underReview'];

export function Tracking({ transfer, now }: { transfer: TransferDetail; now: Date }) {
  const { recipient, customerStatus } = transfer;
  const stages = stagesOf(transfer);
  const done = stages?.filter((s) => s.state === 'done').length ?? 0;
  const delivered = customerStatus.label === 'delivered';
  const deliveredAt = transfer.timeline.find((e) => e.label === 'delivered')?.at;
  const bank = recipient.bankName;
  // "Paid" and "to pay" only where the status says so; elsewhere (cancelled, refunds) just "Total".
  const totalKey: MessageKey =
    customerStatus.label === 'waitingForPayment'
      ? 'track.totalToPay'
      : stages?.some((s) => s.stage === 'payment' && s.state === 'done')
        ? 'track.totalPaid'
        : 'track.total';

  return (
    <div className="flex max-w-[560px] flex-col gap-3.5">
      <Card className="text-center">
        {delivered ? (
          <span className="bg-tone-success-bg text-tone-success-fg mx-auto mb-3 grid size-16 place-items-center rounded-full">
            <Check className="size-8" aria-hidden="true" />
          </span>
        ) : null}
        <div aria-live="polite">
          <StatusChip tone={customerStatus.tone}>{statusText(transfer)}</StatusChip>
        </div>
        <p className="mt-2 text-[34px] leading-tight font-bold tracking-tight">
          {delivered ? (
            t('track.delivered.title', { amount: formatMoney(transfer.receive) })
          ) : (
            <MoneyText minor={transfer.receive.minor} currency={transfer.receive.currency} />
          )}
        </p>
        <p className="text-muted-foreground mt-1">
          {bank && recipient.accountLast4
            ? t('track.to', { name: recipient.name, bank, last4: recipient.accountLast4 })
            : t('track.toName', { name: recipient.name })}
        </p>
        {delivered && deliveredAt ? (
          <p className="text-muted-foreground text-[13px]">
            {t('track.delivered.at', { time: formatWhen(deliveredAt, now) })}
          </p>
        ) : null}
        {stages ? (
          <div aria-hidden="true" className="bg-muted mt-4 h-1.5 overflow-hidden rounded-full">
            <div
              className="bg-primary h-full rounded-full"
              style={{ width: `${(done * 100) / stages.length}%` }}
            />
          </div>
        ) : null}
        {transfer.expectedBy ? (
          <p className="text-muted-foreground mt-2 text-[13px]">
            {t('track.expectedBy', { time: formatDateTime(transfer.expectedBy) })}
          </p>
        ) : null}
        {!customerStatus.terminal ? (
          <p className="text-muted-foreground mt-2 text-[13px]">{t('track.updating')}</p>
        ) : null}
      </Card>

      <Card>
        {stages ? (
          <ol aria-label={t('track.progress')}>
            {stages.map((s, i) => (
              <li
                key={s.stage}
                aria-current={s.state === 'current' ? 'step' : undefined}
                className="relative flex gap-3 pb-5 last:pb-0"
              >
                {i < stages.length - 1 ? (
                  <span
                    aria-hidden="true"
                    className={cn(
                      'absolute top-6 bottom-0 left-[11px] w-0.5',
                      s.state === 'done' ? 'bg-tone-success-fg' : 'bg-muted',
                    )}
                  />
                ) : null}
                <span
                  aria-hidden="true"
                  className={cn(
                    'z-10 grid size-6 shrink-0 place-items-center rounded-full',
                    s.state === 'done' && 'bg-tone-success-fg text-background',
                    s.state === 'current' && 'bg-primary',
                    s.state === 'upcoming' && 'bg-muted',
                  )}
                >
                  {s.state === 'done' ? <Check className="size-3.5" /> : null}
                </span>
                <div>
                  <p
                    className={cn(
                      'font-semibold',
                      s.state === 'upcoming' && 'text-muted-foreground',
                    )}
                  >
                    {s.stage === 'sending'
                      ? bank
                        ? t('track.stage.sending', { bank })
                        : t('track.stage.sendingNoBank')
                      : t(STAGE_LABEL[s.stage][s.state === 'done' ? 0 : 1])}
                  </p>
                  <p
                    className={cn(
                      'text-muted-foreground text-[13px]',
                      // The tick and the dot say it visually; screen readers get the words.
                      s.state !== 'current' && 'sr-only',
                    )}
                  >
                    {s.state === 'current' && SHOWS_STATUS.includes(customerStatus.label)
                      ? statusText(transfer)
                      : t(STATE_LABEL[s.state])}
                  </p>
                  {s.at ? (
                    <p className="text-muted-foreground text-[13px]">
                      {s.stage === 'setUp'
                        ? `${formatWhen(s.at, now)} · ${transfer.ref}`
                        : formatWhen(s.at, now)}
                    </p>
                  ) : null}
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <>
            <h2 className="mb-3 text-base font-semibold">{t('track.history')}</h2>
            <ol aria-label={t('track.history')} className="flex flex-col gap-3">
              {transfer.timeline.map((e) => (
                <li key={`${e.label}-${e.at}`} className="flex justify-between gap-3">
                  <span className="font-semibold">
                    {statusText({ customerStatus: { ...customerStatus, label: e.label } })}
                  </span>
                  <span className="text-muted-foreground text-[13px]">{formatWhen(e.at, now)}</span>
                </li>
              ))}
            </ol>
          </>
        )}
      </Card>

      <Card>
        <dl className="divide-border divide-y text-[14px]">
          <Row label={t('transfer.column.youSent')}>
            <MoneyText minor={transfer.send.minor} currency={transfer.send.currency} />
          </Row>
          <Row label={t('quote.fee')}>
            <MoneyText minor={transfer.fee.minor} currency={transfer.fee.currency} />
          </Row>
          <Row label={t('quote.rate')}>
            {t('quote.rateLine', {
              from: transfer.send.currency,
              rate: formatRate(transfer.rate, transfer.rate.split('.')[1]?.length ?? 0),
              to: transfer.receive.currency,
            })}
          </Row>
          <Row label={t('transfer.column.reference')}>{transfer.ref}</Row>
          <Row label={t(totalKey)}>
            <MoneyText minor={transfer.total.minor} currency={transfer.total.currency} />
          </Row>
        </dl>
      </Card>

      <TransferActions transfer={transfer} />
      {delivered ? (
        <>
          <Button asChild variant="outline" size="lg">
            <NextLink href={`/transfers/${transfer.id}/receipt`}>
              <FileText className="size-4" aria-hidden="true" />
              {t('track.receipt')}
            </NextLink>
          </Button>
          <Button asChild size="lg">
            <NextLink href="/send">{t('track.sendAgain')}</NextLink>
          </Button>
        </>
      ) : null}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3 py-2.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-semibold">{children}</dd>
    </div>
  );
}
