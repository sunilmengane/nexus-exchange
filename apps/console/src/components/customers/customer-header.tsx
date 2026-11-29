// story: T2-02 · screen: T04 (docs/mockups/screens/T04-customer.png) header and summary
// Name, staff status (07 §5, OQ-61), tier, risk band and type, reference and "customer since", then
// the five summary figures. Freeze, reset two-step login and message arrive with T2-03, T2-04 and the
// messaging story, rendered from the API `actions` array (rule 14).
import { formatMonthYear, formatWhen, t } from '@nexus/i18n';
import { Card, InitialsAvatar, MoneyText, StatusChip } from '@nexus/ui';
import type { ReactNode } from 'react';
import type { TenantCustomerDetail } from '../../lib/api/schemas';
import { RISK, TYPE, customerStatusText } from './customers-table';

/** "T2" -> "Tier 2", "B2" -> "Business tier 2", "BUSINESS" -> "Business"; unknown codes as they are. */
export function tierText(code: string): string {
  const personal = /^T(\d)$/.exec(code);
  if (personal?.[1]) return t('console.c360.tier', { n: personal[1] });
  const business = /^B(\d)$/.exec(code);
  if (business?.[1]) return t('console.c360.businessTier', { n: business[1] });
  // 09 §3: businesses have the single tier BUSINESS (limits per approval).
  if (code === 'BUSINESS') return t('console.cust.type.BUSINESS');
  return code;
}

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground text-[12.5px]">{label}</dt>
      <dd className="text-lg font-bold tabular-nums">{children}</dd>
    </div>
  );
}

export function CustomerHeader({ customer, now }: { customer: TenantCustomerDetail; now: Date }) {
  const { stats } = customer;
  const notYet = <span className="text-muted-foreground">{t('console.c360.notYet')}</span>;
  return (
    <Card className="mb-4 gap-0 p-0">
      <div className="flex flex-wrap items-center gap-4 border-b p-5">
        <InitialsAvatar name={customer.name} tone="warning" className="size-14 text-lg" />
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight">{customer.name}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[13px]">
            <StatusChip tone={customer.staffStatus.tone}>
              {customerStatusText(customer.staffStatus.label)}
            </StatusChip>
            {customer.tier ? <StatusChip tone="info">{tierText(customer.tier)}</StatusChip> : null}
            {customer.riskBand ? (
              <StatusChip tone="neutral">
                {t('console.c360.riskChip', { band: t(RISK[customer.riskBand]) })}
              </StatusChip>
            ) : null}
            <StatusChip tone="neutral">{t(TYPE[customer.type])}</StatusChip>
            <span className="text-muted-foreground">
              {t('console.c360.since', {
                ref: customer.ref,
                date: formatMonthYear(customer.joinedAt),
              })}
            </span>
          </div>
        </div>
      </div>
      <dl
        aria-label={t('console.c360.stats')}
        className="grid grid-cols-2 gap-4 p-5 sm:grid-cols-3 lg:grid-cols-5"
      >
        <Figure label={t('console.c360.sentLifetime')}>
          <MoneyText
            minor={customer.sentLifetime.minor}
            currency={customer.sentLifetime.currency}
          />
        </Figure>
        <Figure label={t('console.c360.transfers')}>
          {stats.transferCount.toLocaleString('en-GB')}
        </Figure>
        <Figure label={t('console.c360.average')}>
          {stats.averageTransfer ? (
            <MoneyText
              minor={stats.averageTransfer.minor}
              currency={stats.averageTransfer.currency}
            />
          ) : (
            notYet
          )}
        </Figure>
        <Figure label={t('console.c360.lastActive')}>
          {stats.lastActiveAt ? formatWhen(stats.lastActiveAt, now) : notYet}
        </Figure>
        <Figure label={t('console.c360.openTickets')}>{stats.openTickets}</Figure>
      </dl>
    </Card>
  );
}
