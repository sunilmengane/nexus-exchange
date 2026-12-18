// story: T1-01, T1-02 · screen: T01 (docs/mockups/screens/T01-overview.png)
// KPI tiles for the chosen period with comparisons, and the "needs attention" queue. The period
// control is a row of links (one row above the content it scopes), so every view has its own URL.
import { basisPointsToPercent, formatMoney, formatMoneyCompact, type Change } from '@nexus/core';
import { formatLongDate, greetingKey, t, type MessageKey } from '@nexus/i18n';
import { cn, PageHeader, StatCard } from '@nexus/ui';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { AttentionList } from '../../../../components/overview/attention-list';
import { VolumeChart } from '../../../../components/overview/volume-chart';
import { PERIODS, type Period } from '../../../../lib/api/schemas';
import { getTenantApi } from '../../../../lib/api/tenant-api';

export const metadata: Metadata = { title: t('console.nav.overview') };
export const dynamic = 'force-dynamic';

const PERIOD_LABEL: Record<Period, MessageKey> = {
  TODAY: 'console.period.TODAY',
  LAST_7_DAYS: 'console.period.LAST_7_DAYS',
  MONTH_TO_DATE: 'console.period.MONTH_TO_DATE',
};

const PERIOD_COMPARE: Record<Period, MessageKey> = {
  TODAY: 'console.compare.TODAY',
  LAST_7_DAYS: 'console.compare.LAST_7_DAYS',
  MONTH_TO_DATE: 'console.compare.MONTH_TO_DATE',
};

function parsePeriod(value: string | string[] | undefined): Period {
  const v = Array.isArray(value) ? value[0] : value;
  return (PERIODS as readonly string[]).includes(v ?? '') ? (v as Period) : 'MONTH_TO_DATE';
}

function trendOf(change: Change | null) {
  return change ? change.direction : undefined;
}

export default async function OverviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>;
  searchParams: Promise<{ period?: string | string[] }>;
}) {
  const [{ tenantSlug }, query] = await Promise.all([params, searchParams]);
  const period = parsePeriod(query.period);
  const api = getTenantApi();
  const now = new Date();
  const [tenant, staff, dashboard, attention] = await Promise.all([
    api.getTenant(),
    api.getStaffProfile(),
    api.getDashboard(period),
    api.getAttention(),
  ]);
  const compare = t(PERIOD_COMPARE[period]);
  const pct = (c: Change | null) =>
    c ? t('console.kpi.percent', { value: c.magnitude }) : undefined;
  const firstName = staff.name.split(/\s+/)[0] ?? staff.name;

  return (
    <>
      <p className="text-muted-foreground mb-2 text-xs font-semibold">
        {t('console.overview.sampleFigures')}
      </p>
      <PageHeader
        title={t(greetingKey(now), { name: firstName })}
        description={t('console.overview.subtitle', {
          date: formatLongDate(now),
          brand: tenant.brandName,
          corridors: tenant.corridorsSummary,
        })}
        actions={
          <nav aria-label={t('console.period.label')}>
            <ul className="bg-muted flex rounded-[10px] p-[3px]">
              {PERIODS.map((p) => (
                <li key={p}>
                  <NextLink
                    href={`/t/${tenantSlug}/overview?period=${p}`}
                    aria-current={p === period ? 'page' : undefined}
                    className={cn(
                      'text-muted-foreground inline-flex h-8 items-center rounded-lg px-3 text-[13px] font-semibold',
                      p === period && 'bg-card text-foreground shadow-sm',
                    )}
                  >
                    {t(PERIOD_LABEL[p])}
                  </NextLink>
                </li>
              ))}
            </ul>
          </nav>
        }
      />

      <section
        aria-label={t('console.kpi.region')}
        className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-3.5"
      >
        <StatCard
          label={t('console.kpi.volume')}
          value={formatMoneyCompact(dashboard.volume)}
          trend={trendOf(dashboard.volumeChange)}
          change={pct(dashboard.volumeChange)}
          caption={` ${compare}`}
        />
        <StatCard
          label={t('console.kpi.transfers')}
          value={dashboard.transfers.toLocaleString('en-GB')}
          trend={trendOf(dashboard.transfersChange)}
          change={pct(dashboard.transfersChange)}
          caption={` ${compare}`}
        />
        <StatCard
          label={t('console.kpi.revenue')}
          value={formatMoney(dashboard.revenue)}
          trend={trendOf(dashboard.revenueChange)}
          change={pct(dashboard.revenueChange)}
          caption={` ${compare}`}
        />
        <StatCard
          label={t('console.kpi.newCustomers')}
          value={dashboard.newCustomers.toLocaleString('en-GB')}
          trend={trendOf(dashboard.newCustomersChange)}
          change={pct(dashboard.newCustomersChange)}
          caption={` ${compare}`}
        />
        <StatCard
          label={t('console.kpi.successRate')}
          value={t('console.kpi.percent', {
            value: basisPointsToPercent(dashboard.successRateBps),
          })}
          trend={trendOf(dashboard.successRateChange)}
          change={
            dashboard.successRateChange
              ? t('console.kpi.points', { value: dashboard.successRateChange.magnitude })
              : undefined
          }
          caption={` ${compare}`}
        />
      </section>

      <div className="mt-3.5 grid items-start gap-3.5 min-[1100px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <VolumeChart points={dashboard.dailyVolume} />
        <AttentionList
          items={attention}
          hrefs={{
            TRANSFERS_ON_HOLD: `/t/${tenantSlug}/transactions?filter=ON_HOLD`,
            FAILED_PAYOUTS: `/t/${tenantSlug}/transactions?filter=NEEDS_ACTION`,
            KYC_TO_REVIEW: `/t/${tenantSlug}/customers?filter=NEEDS_REVIEW`,
          }}
        />
      </div>
    </>
  );
}
