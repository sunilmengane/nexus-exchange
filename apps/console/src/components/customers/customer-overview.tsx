// story: T2-02 · screen: T04 overview tab · rules 1, 11
// Personal details (masked by the API; revealing is a separate audited action, not here yet),
// limits and usage against the tier (06 §6.1), devices and recipients.
import { formatMoney } from '@nexus/core';
import { formatRegion, formatShortDate, formatWhen, t, type MessageKey } from '@nexus/i18n';
import { Card, CardDescription, CardHeader, CardTitle, InitialsAvatar, cn } from '@nexus/ui';
import { MonitorSmartphone } from 'lucide-react';
import type { ReactNode } from 'react';
import type { TenantCustomerDetail } from '../../lib/api/schemas';
import { tierText } from './customer-header';

type Window = TenantCustomerDetail['limits']['windows'][number];

const WINDOW: Record<Window['window'], MessageKey> = {
  ROLLING_30_DAYS: 'console.c360.window.ROLLING_30_DAYS',
  ROLLING_365_DAYS: 'console.c360.window.ROLLING_365_DAYS',
};

/** Whole percent used, from minor units (bigint, rule 1), capped at 100 for the bar. */
export function percentUsed(used: bigint, limit: bigint): number {
  if (limit <= 0n) return 100;
  const pct = (used * 100n) / limit;
  return Number(pct > 100n ? 100n : pct);
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3 border-b py-2.5 text-[13.5px] last:border-b-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-semibold">{children}</dd>
    </div>
  );
}

function Usage({ w }: { w: Window }) {
  const used = formatMoney(w.used);
  if (!w.limit) {
    return (
      <div className="mb-3">
        <div className="flex gap-2 text-[13px]">
          <span className="flex-1">{t(WINDOW[w.window])}</span>
          <b className="tabular-nums">{used}</b>
          <span className="text-muted-foreground">{t('console.c360.perApproval')}</span>
        </div>
      </div>
    );
  }
  const limit = formatMoney(w.limit);
  const pct = percentUsed(w.used.minor, w.limit.minor);
  return (
    <div className="mb-3">
      <div className="flex gap-2 text-[13px]">
        <span className="flex-1">{t(WINDOW[w.window])}</span>
        <b className="tabular-nums">{used}</b>
        <span className="text-muted-foreground tabular-nums">
          {t('console.c360.ofLimit', { limit })}
        </span>
      </div>
      <div
        role="meter"
        aria-label={t(WINDOW[w.window])}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-valuetext={t('console.c360.usage', { used, limit })}
        className="bg-muted mt-1.5 h-1.5 overflow-hidden rounded-full"
      >
        <div
          className={cn('bg-primary h-full rounded-full', pct >= 90 && 'bg-tone-warning-fg')}
          style={{ width: `${Math.max(pct, 1)}%` }}
        />
      </div>
    </div>
  );
}

export function CustomerOverview({ customer, now }: { customer: TenantCustomerDetail; now: Date }) {
  const { personal, limits, devices, recipients } = customer;
  const notGiven = <span className="text-muted-foreground">{t('console.c360.notGiven')}</span>;
  const allChecked = recipients.every((r) => r.nameCheck === 'MATCHED');
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      {personal ? (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>{t('console.c360.personal')}</CardTitle>
              <CardDescription>{t('console.c360.personalNote')}</CardDescription>
            </div>
          </CardHeader>
          <dl>
            <Field label={t('console.c360.email')}>{customer.emailMasked ?? notGiven}</Field>
            <Field label={t('console.c360.phone')}>{personal.phoneMasked ?? notGiven}</Field>
            <Field label={t('console.c360.dob')}>{personal.dateOfBirthMasked ?? notGiven}</Field>
            <Field label={t('console.c360.address')}>{personal.addressMasked ?? notGiven}</Field>
            <Field label={t('console.c360.nationality')}>
              {personal.nationalities.length > 0
                ? personal.nationalities.map(formatRegion).join(', ')
                : notGiven}
            </Field>
            <Field label={t('console.c360.occupation')}>{personal.occupation ?? notGiven}</Field>
          </dl>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <div>
            <CardTitle>{t('console.c360.limits')}</CardTitle>
            {customer.tier ? (
              <CardDescription>
                {limits.reviewedAt
                  ? t('console.c360.tierReviewed', {
                      tier: tierText(customer.tier),
                      date: formatShortDate(limits.reviewedAt),
                    })
                  : tierText(customer.tier)}
              </CardDescription>
            ) : null}
          </div>
        </CardHeader>
        {limits.windows.length > 0 ? (
          limits.windows.map((w) => <Usage key={w.window} w={w} />)
        ) : (
          <p className="text-muted-foreground text-[13.5px]">{t('console.c360.noLimits')}</p>
        )}
        <h3 className="mt-3 mb-1 font-bold">{t('console.c360.devices')}</h3>
        {devices.length === 0 ? (
          <p className="text-muted-foreground text-[13.5px]">{t('console.c360.devicesNone')}</p>
        ) : (
          <ul>
            {devices.map((d) => (
              <li key={d.id} className="flex items-start gap-3 border-b py-2.5 last:border-b-0">
                <span className="bg-tone-info-bg text-tone-info-fg grid size-9 shrink-0 place-items-center rounded-lg">
                  <MonitorSmartphone className="size-4" aria-hidden="true" />
                </span>
                <span className="min-w-0 text-[13.5px]">
                  <b className="block">
                    {d.appVersion
                      ? t('console.c360.appVersion', { name: d.name, version: d.appVersion })
                      : d.name}
                  </b>
                  <small className="text-muted-foreground">
                    {[
                      d.trusted ? t('console.c360.trusted') : null,
                      t('console.c360.lastSeen', { when: formatWhen(d.lastSeenAt, now) }),
                      d.city,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <CardHeader>
          <div>
            <CardTitle>{t('console.c360.recipients')}</CardTitle>
            {recipients.length > 0 ? (
              <CardDescription>
                {recipients.length === 1
                  ? t('console.c360.recipientsSaved.one')
                  : t('console.c360.recipientsSaved.other', { count: String(recipients.length) })}
                {allChecked ? ` · ${t('console.c360.allNameChecked')}` : null}
              </CardDescription>
            ) : null}
          </div>
        </CardHeader>
        {recipients.length === 0 ? (
          <p className="text-muted-foreground text-[13.5px]">{t('console.c360.recipientsNone')}</p>
        ) : (
          <ul>
            {recipients.map((r) => (
              <li
                key={`${r.name}-${r.accountMasked}`}
                className="flex items-center gap-3 border-b py-2.5 text-[13.5px] last:border-b-0"
              >
                <InitialsAvatar name={r.name} tone="info" className="size-8 text-[11px]" />
                <span className="min-w-0 flex-1">
                  <b className="block font-semibold">{r.name}</b>
                  <small className="text-muted-foreground">
                    {r.bankName} {r.accountMasked}
                  </small>
                </span>
                <small
                  className={cn(
                    'text-right',
                    r.lastPayoutFailedAt ? 'text-tone-danger-fg' : 'text-muted-foreground',
                  )}
                >
                  {r.lastPayoutFailedAt
                    ? t('console.c360.payoutFailed', {
                        when: formatWhen(r.lastPayoutFailedAt, now),
                      })
                    : r.transferCount === 1
                      ? t('console.c360.recipientTransfers.one')
                      : t('console.c360.recipientTransfers.other', {
                          count: String(r.transferCount),
                        })}
                </small>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
