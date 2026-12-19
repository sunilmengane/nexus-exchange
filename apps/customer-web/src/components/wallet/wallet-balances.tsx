// story: C9-01, C9-08 · screens W05, M21 · BR-WL-03, BR-WL-10 · One card per wallet currency
// ("Available to send now"), money held for a transfer being paid shown under it, and the
// safeguarding notice (BR-WL-10: safeguarded, not covered by the FSCS). Design tokens only.
import { formatMoney } from '@nexus/core';
import { t } from '@nexus/i18n';
import { Card, CardTitle, MoneyText } from '@nexus/ui';
import { ShieldCheck } from 'lucide-react';
import type { Wallet } from '../../lib/api/schemas';

const CURRENCY_LABEL = {
  GBP: 'wallet.currency.GBP',
  EUR: 'wallet.currency.EUR',
} as const;

function label(currency: string): string {
  return currency in CURRENCY_LABEL
    ? t(CURRENCY_LABEL[currency as keyof typeof CURRENCY_LABEL])
    : currency;
}

// Design tokens only (tenant theming): the card colour is the tenant's --primary, deepened towards
// --foreground, so --primary-foreground text stays above WCAG AA 4.5:1 in light and dark mode.
const CARD_STYLE: Record<string, string> = {
  GBP: 'from-primary to-[color-mix(in_srgb,var(--primary)_85%,var(--foreground))]',
  EUR: 'from-[color-mix(in_srgb,var(--primary)_80%,var(--foreground))] to-[color-mix(in_srgb,var(--primary)_60%,var(--foreground))]',
};
const DEFAULT_CARD_STYLE = CARD_STYLE.EUR;

export function WalletBalances({ wallets }: { wallets: readonly Wallet[] }) {
  return (
    <div className="grid gap-3.5 md:grid-cols-2 min-[1100px]:grid-cols-3">
      {wallets.map((w) => (
        <section
          key={w.currency}
          aria-labelledby={`wallet-${w.currency}`}
          className={`text-primary-foreground rounded-xl bg-linear-to-br p-5 ${CARD_STYLE[w.currency] ?? DEFAULT_CARD_STYLE}`}
        >
          <h2 id={`wallet-${w.currency}`} className="text-[13px]">
            {label(w.currency)}
          </h2>
          <MoneyText
            minor={w.available.minor}
            currency={w.available.currency}
            className="mt-2 block text-4xl font-bold tracking-tight"
          />
          <p className="mt-3 text-[13px]">{t('wallet.availableNow')}</p>
          {w.reserved.minor > 0n ? (
            <>
              <p className="mt-1 text-[13px]">
                {t('wallet.reserved', { amount: formatMoney(w.reserved) })}
              </p>
              <p className="mt-1 text-[13px]">
                {t('wallet.balance', { amount: formatMoney(w.balance) })}
              </p>
            </>
          ) : null}
        </section>
      ))}
      <Card>
        <CardTitle className="flex items-center gap-2 text-base">
          <ShieldCheck className="size-4" aria-hidden="true" />
          {t('wallet.protection.title')}
        </CardTitle>
        <p className="text-muted-foreground mt-2 text-sm">{t('wallet.protection.body')}</p>
      </Card>
    </div>
  );
}
