// story: C9-02 · screen: M22 (docs/mockups/screens/M22-add-money.png)
// Add money to the GBP wallet. Step 1 (a plain GET form, no script needed): how much, how to pay, the
// fee (free, C9-08), the cap left (BR-WL-11) and the FSCS notice (BR-WL-10). An amount past the cap
// is refused here, before any payment (EC-WL-02); the API checks again. Step 2 (?amount=&method=CARD)
// is the card form, as a top-up. Pay by bank waits for the Open Banking pay-in (OQ-283). With
// wallets switched off for new top-ups the page says so (EC-WL-07); balances stay on /wallet.
import { formatMoney, parseAmountInput } from '@nexus/core';
import { t } from '@nexus/i18n';
import { Alert, Button, Card, EmptyState, Input, Label, MoneyText, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { CardPaymentForm } from '../../../../components/pay/card-payment-form';
import { getProfile } from '../../../../lib/api/account-source';
import { getCardConfig, listSavedCards } from '../../../../lib/api/cards-source';
import { getWalletLimits } from '../../../../lib/api/wallet-source';

export const metadata: Metadata = { title: t('topUp.title') };
export const dynamic = 'force-dynamic';

const PRESETS = ['50', '100', '200', '500'] as const;
const gbp = (minor: bigint) => formatMoney({ minor, currency: 'GBP' });

export default async function AddMoneyPage({
  searchParams,
}: {
  searchParams: Promise<{ amount?: string; method?: string }>;
}) {
  const params = await searchParams;
  const limits = await getWalletLimits('GBP');
  const header = <PageHeader title={t('topUp.title')} />;
  if (!limits || !limits.canTopUp) {
    return (
      <>
        {header}
        <Card>
          <EmptyState title={t('topUp.off.title')} body={t('topUp.off.body')} />
          <div className="mt-4 flex justify-center">
            <Button asChild>
              <NextLink href="/wallet">{t('topUp.back')}</NextLink>
            </Button>
          </div>
        </Card>
      </>
    );
  }

  const typed = (params.amount ?? '').slice(0, 20);
  const minor = typed ? parseAmountInput(typed, 'GBP') : null;
  const invalid = typed !== '' && (minor === null || minor <= 0n);
  const overCap = minor !== null && minor > limits.headroomMinor;
  const ready = minor !== null && minor > 0n && !overCap && params.method === 'CARD';

  if (ready) {
    const [config, savedCards, profile] = await Promise.all([
      getCardConfig(),
      listSavedCards(),
      getProfile(),
    ]);
    if (config) {
      return (
        <>
          <PageHeader
            title={t('topUp.title')}
            description={t('topUp.cardStep', { amount: gbp(minor) })}
          />
          <CardPaymentForm
            transferId=""
            topUpCurrency="GBP"
            totalMinor={minor.toString()}
            recipientName={t('topUp.payee', { currency: 'GBP' })}
            savedCards={savedCards}
            defaultName={profile.displayName ?? ''}
            doneHref="/wallet"
          />
        </>
      );
    }
  }

  const amountMinor = minor !== null && minor > 0n ? minor : 0n;
  return (
    <>
      {header}
      <form method="get" action="/wallet/add" className="grid gap-3.5 md:grid-cols-[1fr_340px]">
        <Card>
          <h2 className="text-[28px] font-bold tracking-tight">{t('topUp.howMuch')}</h2>
          <p className="text-muted-foreground mb-3 text-[14px]">
            {t('topUp.toWallet', { balance: gbp(limits.balanceMinor) })}
          </p>
          <Label htmlFor="amount">{t('topUp.amountLabel')}</Label>
          <Input
            id="amount"
            name="amount"
            inputMode="decimal"
            autoComplete="off"
            defaultValue={typed}
            aria-invalid={invalid || overCap ? true : undefined}
            aria-describedby="amount-hint"
            className="text-[24px] font-bold"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            {PRESETS.map((p) => (
              <Button key={p} asChild variant="outline" size="sm">
                <NextLink href={`/wallet/add?amount=${p}`}>{gbp(BigInt(p) * 100n)}</NextLink>
              </Button>
            ))}
          </div>
          <p id="amount-hint" className="text-muted-foreground mt-2 text-[13px]">
            {t('topUp.upTo', { amount: gbp(limits.headroomMinor) })}
            {amountMinor > 0n && !overCap
              ? ` · ${t('topUp.newBalance', { amount: gbp(limits.balanceMinor + amountMinor) })}`
              : ''}
          </p>
          {invalid ? (
            <Alert tone="danger" role="alert" className="mt-3">
              <span>{t('topUp.error.amount')}</span>
            </Alert>
          ) : null}
          {overCap ? (
            <Alert tone="danger" role="alert" className="mt-3">
              <span>{t('topUp.error.capAmount', { amount: gbp(limits.headroomMinor) })}</span>
            </Alert>
          ) : null}

          <fieldset className="mt-5">
            <legend className="text-muted-foreground mb-2 text-[14px]">{t('topUp.payWith')}</legend>
            <label className="border-border mb-2 flex items-center gap-3 rounded-lg border p-3 opacity-60">
              <input type="radio" name="method" value="OPEN_BANKING" disabled />
              <span>
                <span className="block font-semibold">{t('topUp.bank')}</span>
                <span className="text-muted-foreground text-[13px]">{t('topUp.bankSoon')}</span>
              </span>
            </label>
            <label className="border-primary flex items-center gap-3 rounded-lg border p-3">
              <input type="radio" name="method" value="CARD" defaultChecked />
              <span>
                <span className="block font-semibold">{t('topUp.card')}</span>
                <span className="text-muted-foreground text-[13px]">{t('topUp.cardHint')}</span>
              </span>
            </label>
          </fieldset>
        </Card>

        <Card className="self-start">
          <dl className="divide-border divide-y text-[14px]">
            <div className="flex justify-between py-2.5">
              <dt className="text-muted-foreground">{t('topUp.youAdd')}</dt>
              <dd className="font-semibold">
                <MoneyText minor={amountMinor} currency="GBP" />
              </dd>
            </div>
            <div className="flex justify-between py-2.5">
              <dt className="text-muted-foreground">{t('topUp.fee')}</dt>
              <dd className="text-tone-success-fg font-semibold">{t('topUp.free')}</dd>
            </div>
            <div className="flex justify-between py-2.5">
              <dt className="text-muted-foreground">{t('topUp.youPay')}</dt>
              <dd className="font-bold">
                <MoneyText minor={amountMinor} currency="GBP" />
              </dd>
            </div>
          </dl>
          <Alert tone="info" className="my-3">
            <span>
              <strong className="block">{t('wallet.protection.title')}</strong>
              {t('wallet.protection.body')}
            </span>
          </Alert>
          <p className="text-muted-foreground mb-3 text-[13px]">{t('topUp.cardHold')}</p>
          <Button type="submit" size="lg" className="w-full">
            {amountMinor > 0n && !overCap
              ? t('topUp.submitAmount', { amount: gbp(amountMinor) })
              : t('topUp.submit')}
          </Button>
        </Card>
      </form>
    </>
  );
}
