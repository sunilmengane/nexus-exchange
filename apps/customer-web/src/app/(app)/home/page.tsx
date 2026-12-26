// story: C5-01, C9-01, C11-01 · screen: W01 (docs/mockups/screens/W01-home.png)
// Server component: data comes from the CustomerApi on the server; only the calculator is client-side.
import { formatMoney } from '@nexus/core';
import { t } from '@nexus/i18n';
import {
  Alert,
  Button,
  Card,
  CardAction,
  CardHeader,
  CardTitle,
  EmptyState,
  MoneyText,
  PageHeader,
  RateDisplay,
} from '@nexus/ui';
import { ArrowDown, ArrowLeftRight, Clock, Plus, Send, TriangleAlert } from 'lucide-react';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import NextLink from 'next/link';
import { QuoteCalculator } from '../../../components/quote-calculator';
import { TransferTable } from '../../../components/transfers/transfer-table';
import { getLimits, getProfile, listWallets } from '../../../lib/api/account-source';
import { getKycOrNull } from '../../../lib/api/kyc-source';
import { listRecipients } from '../../../lib/api/recipients-source';
import { SetupChecklist } from '../../../components/kyc/setup-checklist';
import { KycTasksBanner } from '../../../components/kyc/tasks-banner';
import { nextKycPath } from '../../../lib/kyc/wizard';
import { indicativeQuote } from '../../../lib/api/quotes-source';
import type { CustomerTransfer } from '../../../lib/api/schemas';
import { listTransfers } from '../../../lib/api/transfers-source';
import { formatLongDate, greetingKey } from '../../../lib/format';

export const metadata: Metadata = { title: t('customer.nav.home') };
export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const now = new Date();
  // C3-01: a customer still to verify continues the wizard; one being checked sees M07's banner.
  // When the status cannot be read, Send stays closed and nothing redirects.
  const [kyc, profile, limits, wallets, recent, needing, rate, recipients] = await Promise.all([
    getKycOrNull(),
    getProfile(),
    getLimits(),
    listWallets(),
    listTransfers({ limit: 4 }),
    listTransfers({ limit: 2, filter: 'NEEDS_YOU' }),
    // P5-02: today's rate is a live quote; when rates are unavailable the card says so.
    indicativeQuote({ minor: 10000n, currency: 'GBP' }, 'NGN').catch(() => null),
    listRecipients().catch(() => null),
  ]);
  const next = kyc ? nextKycPath(kyc) : null;
  if (next) redirect(next);
  const canSend = kyc?.canSend ?? false;
  const needsYou = needing.data;
  const name = profile.firstName ?? profile.displayName;
  const gbp = wallets.find((w) => w.currency === 'GBP');
  const others = wallets.filter((w) => w.currency !== 'GBP');
  // No bar when the limit is set per approval (tier 3): there is no number to measure against.
  const allowance = limits.limit
    ? {
        text: t('home.limit.value', {
          used: formatMoney(limits.used),
          limit: formatMoney(limits.limit),
        }),
        percent:
          limits.limit.minor > 0n
            ? Math.min(100, Number((limits.used.minor * 1000n) / limits.limit.minor) / 10)
            : 0,
      }
    : null;

  return (
    <>
      <PageHeader
        title={name ? t(greetingKey(now), { name }) : t('customer.nav.home')}
        description={formatLongDate(now)}
      />

      {kyc?.status === 'VERIFYING' ? (
        <Alert tone="warning" className="mb-4">
          <Clock aria-hidden="true" />
          <p>
            <strong>{t('kyc.pending.title')}</strong> {t('kyc.pending.body')}
          </p>
        </Alert>
      ) : null}
      {kyc ? <KycTasksBanner tasks={kyc.tasks} /> : null}
      {kyc?.status === 'UNDER_REVIEW' ? (
        <Alert tone="warning" className="mb-4">
          <Clock aria-hidden="true" />
          <p>
            <strong>{t('kyc.underReview.title')}</strong> {t('kyc.underReview.body')}
          </p>
        </Alert>
      ) : null}
      {!kyc ? (
        <Alert tone="warning" className="mb-4">
          <TriangleAlert aria-hidden="true" />
          <p>{t('kyc.unavailable')}</p>
        </Alert>
      ) : null}
      {kyc && (kyc.status === 'VERIFYING' || kyc.status === 'UNDER_REVIEW') ? (
        <SetupChecklist kyc={kyc} hasRecipient={(recipients?.length ?? 0) > 0} />
      ) : null}
      {kyc?.status === 'REJECTED' && !canSend ? (
        <Alert tone="danger" className="mb-4">
          <TriangleAlert aria-hidden="true" />
          <p>
            <strong>{t('kyc.rejected.title')}</strong> {t('kyc.rejected.body')}
          </p>
        </Alert>
      ) : null}

      {needsYou.length > 0 ? (
        <section aria-label={t('home.needsYou.region')} className="mb-4 flex flex-col gap-2">
          {needsYou.map((tr) => (
            <Alert key={tr.id} tone="danger">
              <TriangleAlert aria-hidden="true" />
              <p>
                <strong>
                  {t('home.needsYou.title', {
                    amount: formatMoney(tr.send),
                    name: firstName(tr.recipient.name),
                  })}
                </strong>{' '}
                {needsYouDetail(tr)}
              </p>
              <NextLink
                href={`/transfers/${tr.id}`}
                className="bg-card text-foreground ml-auto shrink-0 rounded-[10px] border px-3 py-1.5 text-[13px] font-semibold"
              >
                {t('home.needsYou.action')}
              </NextLink>
            </Alert>
          ))}
        </section>
      ) : null}

      <div className="grid gap-3.5 min-[1100px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section
          aria-labelledby="balance-title"
          className="from-primary text-primary-foreground rounded-xl bg-linear-to-br to-sky-500 p-5"
        >
          <h2 id="balance-title" className="text-[13px] opacity-90">
            {t('home.balance.title')}
          </h2>
          <p className="mt-1 flex flex-wrap items-baseline gap-2">
            {gbp ? (
              <MoneyText
                minor={gbp.balance.minor}
                currency="GBP"
                className="text-4xl font-bold tracking-tight"
              />
            ) : null}
            {others.map((w) => (
              <span key={w.currency} className="text-lg font-semibold opacity-90">
                + <MoneyText minor={w.balance.minor} currency={w.balance.currency} />
              </span>
            ))}
          </p>

          <div className="mt-4 flex flex-wrap gap-2">
            {canSend ? (
              <NextLink
                href="/send"
                className="inline-flex h-[38px] items-center gap-2 rounded-[10px] bg-white/20 px-3.5 text-sm font-semibold hover:bg-white/30 [&_svg]:size-4"
              >
                <Send aria-hidden="true" />
                {t('home.actions.send')}
              </NextLink>
            ) : (
              // M07: the balance actions are shown closed until the details are checked.
              <>
                {(
                  [
                    [Send, 'home.actions.send'],
                    [Plus, 'home.actions.addMoney'],
                    [ArrowLeftRight, 'home.actions.convert'],
                    [ArrowDown, 'home.actions.request'],
                  ] as const
                ).map(([Icon, label]) => (
                  <button
                    key={label}
                    type="button"
                    disabled
                    aria-describedby="send-closed"
                    className="inline-flex h-[38px] items-center gap-2 rounded-[10px] bg-white/10 px-3.5 text-sm font-semibold opacity-60 [&_svg]:size-4"
                  >
                    <Icon aria-hidden="true" />
                    {t(label)}
                  </button>
                ))}
                <p id="send-closed" className="w-full text-sm opacity-90">
                  {t('kyc.sendClosed')}
                </p>
              </>
            )}
          </div>

          {allowance ? (
            <div className="mt-5 rounded-lg bg-white/15 p-3">
              <div className="flex justify-between text-[13px]">
                <span id="limit-label">{t('home.limit.label')}</span>
                <span className="font-semibold">{allowance.text}</span>
              </div>
              <div
                role="progressbar"
                aria-labelledby="limit-label"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={allowance.percent}
                aria-valuetext={allowance.text}
                className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/30"
              >
                <div
                  className="h-full rounded-full bg-white"
                  style={{ width: `${allowance.percent}%` }}
                />
              </div>
            </div>
          ) : null}

          <div className="mt-3 rounded-lg bg-white/15 p-3">
            <p className="text-[13px] opacity-90">{t('home.rate.title')}</p>
            <p className="text-lg font-bold">
              {rate ? (
                <RateDisplay
                  rate={rate.rateDisplay}
                  decimals={rate.rateDisplay.split('.')[1]?.length ?? 0}
                >
                  {(r) => t('quote.rateLine', { from: 'GBP', rate: r, to: 'NGN' })}
                </RateDisplay>
              ) : (
                t('home.rate.unavailable')
              )}
            </p>
          </div>
        </section>

        <QuoteCalculator initialText="300" remaining={limits.remaining} />
      </div>

      <Card className="mt-3.5 p-0">
        <CardHeader className="mb-0 px-4 pt-4 pb-3">
          <CardTitle className="text-lg">{t('home.recent.title')}</CardTitle>
          <CardAction>
            <Button asChild variant="outline" size="sm">
              <NextLink href="/transfers">{t('common.seeAll')}</NextLink>
            </Button>
          </CardAction>
        </CardHeader>
        {recent.data.length === 0 ? (
          <EmptyState title={t('home.recent.empty')} />
        ) : (
          <TransferTable transfers={recent.data} now={now} caption={t('home.recent.title')} />
        )}
      </Card>
    </>
  );
}

function firstName(name: string): string {
  return name.split(/\s+/)[0] ?? name;
}

/** What to tell the customer, chosen from the server's actions (never from raw state, 11 §5). */
function needsYouDetail(tr: CustomerTransfer): string {
  if (tr.actions.includes('CORRECT_RECIPIENT'))
    return t('home.needsYou.payoutFailed', { bank: tr.recipient.bankName ?? '' });
  if (tr.actions.includes('PAY')) return t('home.needsYou.awaitingPayment');
  if (tr.actions.includes('ACCEPT_REQUOTE')) return t('home.needsYou.requote');
  if (tr.actions.includes('TOP_UP')) return t('home.needsYou.topUp');
  return t('home.needsYou.generic');
}
