// story: P9-04, C3-02 · screen: /profile/limits (23 §2)
// Server component: the customer's tier and limits from GET /v1/me/limits (06 §6.1). What is sent
// counts every account of the same person (BR-KYC-01). C3-02: what the next tier needs and a "Raise
// my limit" button, or how the open request stands (never a reason, rule 12). Design tokens and
// i18n keys only (rule 14).
import { formatMoney, type Money } from '@nexus/core';
import { t } from '@nexus/i18n';
import { Alert, Button, Card, CardTitle, PageHeader, buttonVariants } from '@nexus/ui';
import Link from 'next/link';
import type { Metadata } from 'next';
import { getLimits } from '../../../../lib/api/account-source';
import type { Limits } from '../../../../lib/api/schemas';
import { askForUpgrade } from './actions';

export const metadata: Metadata = { title: t('limits.title') };
export const dynamic = 'force-dynamic';

const TIER_LABEL = {
  T0: 'limits.tier.T0',
  T1: 'limits.tier.T1',
  T2: 'limits.tier.T2',
  T3: 'limits.tier.T3',
  BUSINESS: 'limits.tier.BUSINESS',
} as const;

const tierLabel = (tier: string | null) =>
  t(TIER_LABEL[(tier ?? 'T0') as keyof typeof TIER_LABEL] ?? TIER_LABEL.T0);

const amount = (m: Money | null) => (m ? formatMoney(m) : t('limits.perApproval'));

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <dt className="text-muted-foreground text-sm">{label}</dt>
      <dd className="text-sm font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function WindowCard({
  id,
  title,
  window,
}: {
  id: string;
  title: string;
  window: Limits['rolling30'];
}) {
  return (
    <Card>
      <section aria-labelledby={id}>
        <CardTitle id={id} className="text-base">
          {title}
        </CardTitle>
        <dl className="mt-3">
          <Row label={t('limits.cap')} value={amount(window.cap)} />
          <Row label={t('limits.used')} value={formatMoney(window.used)} />
          <Row label={t('limits.remaining')} value={amount(window.remaining)} />
        </dl>
      </section>
    </Card>
  );
}

function UpgradeCard({ upgrade, failed }: { upgrade: Limits['upgrade']; failed: boolean }) {
  const { nextTier, requirements, request } = upgrade;
  if (!request && !nextTier)
    return <p className="text-muted-foreground text-sm">{t('limits.raise')}</p>;
  return (
    <Card>
      <section aria-labelledby="limits-upgrade">
        <CardTitle id="limits-upgrade" className="text-base">
          {t('limits.upgrade.title')}
        </CardTitle>
        {request?.status === 'UNDER_REVIEW' ? (
          <p className="mt-2 text-sm">{t('limits.upgrade.underReview')}</p>
        ) : request ? (
          <>
            <p className="mt-2 text-sm">{t('limits.upgrade.documentsNeeded')}</p>
            <Link href="/profile/documents" className={buttonVariants({ className: 'mt-3' })}>
              {t('limits.upgrade.sendDocuments')}
            </Link>
          </>
        ) : nextTier ? (
          <>
            <p className="mt-2 text-sm">
              {t('limits.upgrade.body', { tier: tierLabel(nextTier) })}
            </p>
            {requirements.length > 0 ? (
              <>
                <p className="text-muted-foreground mt-2 text-sm">{t('limits.upgrade.needs')}</p>
                <ul className="mt-1 list-disc pl-5 text-sm">
                  {requirements.map((doc) => (
                    <li key={doc}>{t(`kycDocs.doc.${doc}`)}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="text-muted-foreground mt-2 text-sm">
                {t('limits.upgrade.noDocuments')}
              </p>
            )}
            {failed ? (
              <Alert tone="warning" className="mt-3">
                {t('limits.upgrade.notStarted')}
              </Alert>
            ) : null}
            <form action={askForUpgrade} className="mt-3">
              <input type="hidden" name="targetTier" value={nextTier} />
              <Button type="submit">{t('limits.upgrade.ask')}</Button>
            </form>
          </>
        ) : null}
      </section>
    </Card>
  );
}

export default async function LimitsPage({
  searchParams,
}: {
  searchParams?: Promise<{ upgrade?: string }>;
} = {}) {
  const limits = await getLimits();
  const failed = (await searchParams)?.upgrade === 'failed';
  const cannotSend = limits.perTransfer.minor === 0n;
  return (
    <>
      <PageHeader title={t('limits.title')} description={t('limits.description')} />
      <div className="grid gap-3.5">
        <Card>
          <p className="text-muted-foreground text-sm">{t('limits.tier')}</p>
          <p className="mt-1 text-xl font-bold">{tierLabel(limits.tier)}</p>
          {cannotSend ? (
            <Alert tone="info" className="mt-3">
              {t('limits.cannotSend')}
            </Alert>
          ) : null}
        </Card>
        <div className="grid gap-3.5 md:grid-cols-3">
          <Card>
            <section aria-labelledby="limits-per-transfer">
              <CardTitle id="limits-per-transfer" className="text-base">
                {t('limits.perTransfer')}
              </CardTitle>
              <p className="mt-3 text-2xl font-bold tabular-nums">
                {formatMoney(limits.perTransfer)}
              </p>
              <p className="text-muted-foreground mt-1 text-sm">{t('limits.perTransfer.body')}</p>
            </section>
          </Card>
          <WindowCard id="limits-30" title={t('limits.rolling30')} window={limits.rolling30} />
          <WindowCard id="limits-365" title={t('limits.rolling365')} window={limits.rolling365} />
        </div>
        <UpgradeCard upgrade={limits.upgrade} failed={failed} />
      </div>
    </>
  );
}
