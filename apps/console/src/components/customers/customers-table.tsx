// story: T2-01, T2-02 · screen: T03 (docs/mockups/screens/T03-customers.png)
// Customer, masked email (rule 11), reference, type, tier, staff status (07 §5, OQ-61), risk band,
// lifetime sent and when they joined. The name links to the customer 360 (T2-02) and stretches over
// the row, so the whole row is clickable while keyboard users tab one link per row.
import { hasMessage, t, type MessageKey } from '@nexus/i18n';
import {
  InitialsAvatar,
  MoneyText,
  StatusChip,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@nexus/ui';
import NextLink from 'next/link';
import type { TenantCustomer } from '../../lib/api/schemas';

export const TYPE: Record<TenantCustomer['type'], MessageKey> = {
  INDIVIDUAL: 'console.cust.type.INDIVIDUAL',
  BUSINESS: 'console.cust.type.BUSINESS',
};

export const RISK: Record<NonNullable<TenantCustomer['riskBand']>, MessageKey> = {
  LOW: 'console.cust.risk.LOW',
  MEDIUM: 'console.cust.risk.MEDIUM',
  HIGH: 'console.cust.risk.HIGH',
};

export function customerStatusText(label: string): string {
  const key = `staff.customer.status.${label}`;
  return hasMessage(key) ? t(key) : t('staff.customer.status.registered');
}

/** "Today" for today in London, otherwise "Mar 2025" (the mockup's joined column). */
export function formatJoined(iso: string, now: Date): string {
  const day = (d: Date) =>
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', dateStyle: 'short' }).format(d);
  const at = new Date(iso);
  if (day(at) === day(now)) return t('console.cust.today');
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    month: 'short',
    year: 'numeric',
  }).format(at);
}

export function CustomersTable({
  customers,
  now,
  hrefFor,
}: {
  customers: readonly TenantCustomer[];
  now: Date;
  /** The customer 360 URL for a customer id. */
  hrefFor: (id: string) => string;
}) {
  const none = <span aria-label={t('console.cust.none')}>–</span>;
  return (
    <Table aria-label={t('console.nav.customers')}>
      <TableHeader>
        <TableRow>
          <TableHead>{t('console.cust.customer')}</TableHead>
          <TableHead>{t('console.cust.reference')}</TableHead>
          <TableHead>{t('console.cust.type')}</TableHead>
          <TableHead>{t('console.cust.tier')}</TableHead>
          <TableHead>{t('console.cust.status')}</TableHead>
          <TableHead>{t('console.cust.risk')}</TableHead>
          <TableHead numeric>{t('console.cust.sentLifetime')}</TableHead>
          <TableHead>{t('console.cust.joined')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {customers.map((c) => (
          <TableRow key={c.id} className="hover:bg-muted/60 relative">
            <TableCell className="min-w-52 whitespace-normal">
              <div className="flex items-center gap-2.5">
                <InitialsAvatar name={c.name} tone="warning" />
                <div>
                  <NextLink
                    href={hrefFor(c.id)}
                    className="focus-visible:ring-ring block rounded-sm font-semibold after:absolute after:inset-0 focus-visible:ring-2 focus-visible:outline-none"
                  >
                    {c.name}
                  </NextLink>
                  {c.emailMasked ? (
                    <p className="text-muted-foreground text-xs">{c.emailMasked}</p>
                  ) : null}
                </div>
              </div>
            </TableCell>
            <TableCell className="text-muted-foreground">{c.ref}</TableCell>
            <TableCell>{t(TYPE[c.type])}</TableCell>
            <TableCell>{c.tier === 'BUSINESS' ? t(TYPE.BUSINESS) : (c.tier ?? none)}</TableCell>
            <TableCell>
              <StatusChip tone={c.staffStatus.tone}>
                {customerStatusText(c.staffStatus.label)}
              </StatusChip>
            </TableCell>
            <TableCell>{c.riskBand ? t(RISK[c.riskBand]) : none}</TableCell>
            <TableCell numeric className="font-semibold">
              <MoneyText minor={c.sentLifetime.minor} currency={c.sentLifetime.currency} />
            </TableCell>
            <TableCell className="text-muted-foreground">{formatJoined(c.joinedAt, now)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
