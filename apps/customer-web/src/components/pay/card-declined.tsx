// story: C8-05 · screen: M25 (docs/mockups/screens/M25-card-declined.png) · BR-PI-10
// Card declined: says nothing was taken and the rate is still locked, gives likely reasons in plain
// words (never the decline code), offers Pay by bank first and another debit card second. When the
// card has reached the three-declines limit it says so, with the time it can be used again.
import { formatWhen, t } from '@nexus/i18n';
import { Alert, Card } from '@nexus/ui';
import { ChevronRight, CreditCard, Landmark, MessageSquare, ShieldCheck } from 'lucide-react';
import NextLink from 'next/link';
import type { ReactNode } from 'react';

function Choice({
  icon,
  title,
  detail,
  onClick,
  href,
}: {
  icon: ReactNode;
  title: string;
  detail: string;
  onClick?: () => void;
  href?: string;
}) {
  const body = (
    <>
      <span className="bg-tone-info-bg text-primary grid size-11 place-items-center rounded-xl [&_svg]:size-5">
        {icon}
      </span>
      <span className="flex-1 text-left">
        <span className="block text-[15px] font-semibold">{title}</span>
        <span className="text-muted-foreground block text-[13px]">{detail}</span>
      </span>
      <ChevronRight className="text-muted-foreground size-5" aria-hidden="true" />
    </>
  );
  const cls =
    'border-border bg-card hover:border-muted-foreground/40 flex w-full items-center gap-3 rounded-2xl border p-4';
  return href ? (
    <NextLink href={href} className={cls}>
      {body}
    </NextLink>
  ) : (
    <button type="button" onClick={onClick} className={cls}>
      {body}
    </button>
  );
}

export function CardDeclined({
  card,
  blockedUntil,
  payByBankHref,
  onTryAnother,
}: {
  card: { brand: string; last4: string } | null;
  /** ISO time when a blocked card can be used again (BR-PI-10), or null. */
  blockedUntil: string | null;
  payByBankHref: string;
  onTryAnother: () => void;
}) {
  return (
    <div className="mx-auto flex max-w-[520px] flex-col gap-4" aria-live="polite">
      <div className="flex flex-col items-center gap-2 text-center">
        <span className="bg-tone-danger-bg text-tone-danger-fg grid size-16 place-items-center rounded-2xl">
          <CreditCard className="size-7" aria-hidden="true" />
        </span>
        <h2 className="text-[26px] font-bold tracking-tight">
          {blockedUntil ? t('card.blocked.title') : t('card.declined.title')}
        </h2>
        {card ? (
          <p className="text-muted-foreground">
            {t('card.declined.card', { brand: brandName(card.brand), last4: card.last4 })}
          </p>
        ) : null}
      </div>

      <Alert tone="success">
        <ShieldCheck aria-hidden="true" />
        <span>
          {blockedUntil
            ? t('card.blocked.body', { time: formatWhen(blockedUntil, new Date()) })
            : t('card.declined.nothingTaken')}
        </span>
      </Alert>

      {blockedUntil ? null : (
        <Card>
          <h3 className="mb-2 text-[15px] font-semibold">{t('card.declined.reasonsTitle')}</h3>
          <ul className="text-muted-foreground list-disc space-y-1 pl-5 text-[14px]">
            <li>{t('card.declined.reason1')}</li>
            <li>{t('card.declined.reason2')}</li>
            <li>{t('card.declined.reason3')}</li>
          </ul>
        </Card>
      )}

      <Choice
        icon={<Landmark />}
        title={t('card.declined.payByBank')}
        detail={t('card.declined.payByBankDetail')}
        href={payByBankHref}
      />
      <Choice
        icon={<CreditCard />}
        title={t('card.declined.tryAnother')}
        detail={t('card.declined.tryAnotherDetail')}
        onClick={onTryAnother}
      />
      <NextLink
        href="/help"
        className="text-primary mx-auto mt-2 flex items-center gap-2 text-[15px] font-semibold"
      >
        <MessageSquare className="size-5" aria-hidden="true" />
        {t('card.declined.chat')}
      </NextLink>
    </div>
  );
}

export function brandName(brand: string): string {
  return brand.charAt(0) + brand.slice(1).toLowerCase();
}
