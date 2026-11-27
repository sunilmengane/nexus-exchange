// story: C5-01, C9-01, C11-01 · screen: W01 (docs/mockups/screens/W01-home.png)
// Server component: data comes from the CustomerApi on the server; only the calculator is client-side.
import { formatMoney } from '@nexus/core';
import { t } from '@nexus/i18n';
import {
  Alert,
  Card,
  CardHeader,
  CardTitle,
  EmptyState,
  InitialsAvatar,
  MoneyText,
  PageHeader,
  RateDisplay,
  StatusChip,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@nexus/ui';
import { Send, TriangleAlert } from 'lucide-react';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { QuoteCalculator } from '../../../components/quote-calculator';
import { getCustomerApi } from '../../../lib/api/customer-api';
import type { CustomerTransfer } from '../../../lib/api/schemas';
import { formatLongDate, formatWhen, greetingKey } from '../../../lib/format';
import { statusText } from '../../../lib/status';

export const metadata: Metadata = { title: t('customer.nav.home') };
export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const api = getCustomerApi();
  const now = new Date();
  const [profile, limits, wallets, recent, rate] = await Promise.all([
    api.getProfile(),
    api.getLimits(),
    api.listWallets(),
    api.listTransfers({ limit: 4 }),
    api.createIndicativeQuote({ send: { minor: 10000n, currency: 'GBP' }, to: 'NGN' }),
  ]);
  const needsYou = recent.data.filter((tr) => tr.customerStatus.needsCustomer).slice(0, 2);
  const gbp = wallets.find((w) => w.currency === 'GBP');
  const others = wallets.filter((w) => w.currency !== 'GBP');
  const usedPercent =
    limits.limit.minor > 0n ? Number((limits.used.minor * 1000n) / limits.limit.minor) / 10 : 0;

  return (
    <>
      <PageHeader
        title={t(greetingKey(now), { name: profile.firstName })}
        description={formatLongDate(now)}
      />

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
            <NextLink
              href="/send"
              className="inline-flex h-[38px] items-center gap-2 rounded-[10px] bg-white/20 px-3.5 text-sm font-semibold hover:bg-white/30 [&_svg]:size-4"
            >
              <Send aria-hidden="true" />
              {t('home.actions.send')}
            </NextLink>
          </div>

          <div className="mt-5 rounded-lg bg-white/15 p-3">
            <div className="flex justify-between text-[13px]">
              <span id="limit-label">{t('home.limit.label')}</span>
              <span className="font-semibold">
                {t('home.limit.value', {
                  used: formatMoney(limits.used),
                  limit: formatMoney(limits.limit),
                })}
              </span>
            </div>
            <div
              role="progressbar"
              aria-labelledby="limit-label"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={usedPercent}
              aria-valuetext={t('home.limit.value', {
                used: formatMoney(limits.used),
                limit: formatMoney(limits.limit),
              })}
              className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/30"
            >
              <div className="h-full rounded-full bg-white" style={{ width: `${usedPercent}%` }} />
            </div>
          </div>

          <div className="mt-3 rounded-lg bg-white/15 p-3">
            <p className="text-[13px] opacity-90">{t('home.rate.title')}</p>
            <p className="text-lg font-bold">
              <RateDisplay
                rate={rate.rateDisplay}
                decimals={rate.rateDisplay.split('.')[1]?.length ?? 0}
              >
                {(r) => t('quote.rateLine', { from: 'GBP', rate: r, to: 'NGN' })}
              </RateDisplay>
            </p>
          </div>
        </section>

        <QuoteCalculator initialText="300" remaining={limits.remaining} />
      </div>

      <Card className="mt-3.5 p-0">
        <CardHeader className="mb-0 px-4 pt-4 pb-3">
          <CardTitle className="text-lg">{t('home.recent.title')}</CardTitle>
        </CardHeader>
        {recent.data.length === 0 ? (
          <EmptyState title={t('home.recent.empty')} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('transfer.column.recipient')}</TableHead>
                <TableHead>{t('transfer.column.reference')}</TableHead>
                <TableHead numeric>{t('transfer.column.youSent')}</TableHead>
                <TableHead numeric>{t('transfer.column.theyGot')}</TableHead>
                <TableHead>{t('transfer.column.status')}</TableHead>
                <TableHead>{t('transfer.column.date')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {recent.data.map((tr) => (
                <TableRow key={tr.id}>
                  <TableCell>
                    <div className="flex items-center gap-2.5">
                      <InitialsAvatar name={tr.recipient.name} tone="info" />
                      <div>
                        <p className="font-semibold">
                          {tr.recipient.name}{' '}
                          <span className="text-muted-foreground text-xs font-semibold">
                            ({tr.recipient.country})
                          </span>
                        </p>
                        <p className="text-muted-foreground text-xs">{tr.recipient.bankName}</p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{tr.ref}</TableCell>
                  <TableCell numeric>
                    <MoneyText minor={tr.send.minor} currency={tr.send.currency} />
                  </TableCell>
                  <TableCell numeric>
                    <MoneyText minor={tr.receive.minor} currency={tr.receive.currency} />
                  </TableCell>
                  <TableCell>
                    <StatusChip tone={tr.customerStatus.tone}>{statusText(tr)}</StatusChip>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {formatWhen(tr.createdAt, now)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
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
    return t('home.needsYou.payoutFailed', { bank: tr.recipient.bankName });
  if (tr.actions.includes('PAY')) return t('home.needsYou.awaitingPayment');
  if (tr.actions.includes('ACCEPT_REQUOTE')) return t('home.needsYou.requote');
  if (tr.actions.includes('TOP_UP')) return t('home.needsYou.topUp');
  return t('home.needsYou.generic');
}
