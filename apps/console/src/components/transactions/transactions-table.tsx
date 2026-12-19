// story: T3-01, T3-02 · screen: T02 (docs/mockups/screens/T02-transactions.png)
// Reference, customer, recipient, amounts, pay-in method, staff status (07 §1.1 via staffStatus,
// rule 12 / OQ-61) and when. The reference is a link that opens the transfer panel (T3-02); it
// stretches over the row so the whole row is clickable, while keyboard users tab one link per row.
import { formatWhen, hasMessage, t, type MessageKey } from '@nexus/i18n';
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
  cn,
} from '@nexus/ui';
import NextLink from 'next/link';
import type { TenantTransfer } from '../../lib/api/schemas';

/** "(GB)" after a name. The API sends ZZ when no country is on file: nothing is shown then. */
export function CountryTag({ code }: { code: string }) {
  if (code === 'ZZ') return null;
  return <span className="text-muted-foreground text-xs font-semibold">({code})</span>;
}

export const PAY_IN: Record<TenantTransfer['payInMethod'], MessageKey> = {
  OPEN_BANKING: 'console.payIn.OPEN_BANKING',
  CARD: 'console.payIn.CARD',
  BANK_TRANSFER: 'console.payIn.BANK_TRANSFER',
  WALLET: 'console.payIn.WALLET',
};

export function staffStatusText(label: string): string {
  const key = `staff.transfer.status.${label}`;
  return hasMessage(key) ? t(key) : t('staff.transfer.status.processing');
}

export function TransactionsTable({
  transfers,
  now,
  hrefFor,
  selectedId = null,
  compact = false,
}: {
  transfers: readonly TenantTransfer[];
  now: Date;
  /** URL that opens a transfer's panel, keeping the list's filter, search and page. */
  hrefFor: (id: string) => string;
  selectedId?: string | null;
  /** T04 transfers tab: one customer's transfers, so no customer, recipient-gets or paid-by. */
  compact?: boolean;
}) {
  return (
    <Table aria-label={t('console.nav.transactions')}>
      <TableHeader>
        <TableRow>
          <TableHead>{t('console.tx.reference')}</TableHead>
          {compact ? null : <TableHead>{t('console.tx.customer')}</TableHead>}
          <TableHead>{t('console.tx.recipient')}</TableHead>
          <TableHead numeric>{t('console.tx.sent')}</TableHead>
          {compact ? null : <TableHead numeric>{t('console.tx.recipientGets')}</TableHead>}
          {compact ? null : <TableHead>{t('console.tx.paidBy')}</TableHead>}
          <TableHead>{t('console.tx.status')}</TableHead>
          <TableHead>{t('console.tx.created')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {transfers.map((tr) => (
          <TableRow
            key={tr.id}
            className={cn('hover:bg-muted/60 relative', tr.id === selectedId && 'bg-muted')}
          >
            <TableCell className="font-semibold">
              <NextLink
                href={hrefFor(tr.id)}
                scroll={false}
                data-transfer-link={tr.id}
                aria-label={t('console.txd.open', { ref: tr.ref })}
                aria-current={tr.id === selectedId ? 'true' : undefined}
                className="focus-visible:ring-ring rounded-sm after:absolute after:inset-0 focus-visible:ring-2 focus-visible:outline-none"
              >
                {tr.ref}
              </NextLink>
            </TableCell>
            {compact ? null : (
              <TableCell className="min-w-44 whitespace-normal">
                <div className="flex items-center gap-2">
                  <InitialsAvatar
                    name={tr.customer.name}
                    tone="warning"
                    className="size-7 text-[11px]"
                  />
                  <span>
                    {tr.customer.name} <CountryTag code={tr.customer.country} />
                  </span>
                </div>
              </TableCell>
            )}
            <TableCell className="text-muted-foreground min-w-48 whitespace-normal">
              {tr.recipient.name} <CountryTag code={tr.recipient.country} /> ·{' '}
              {tr.recipient.bankName}
            </TableCell>
            <TableCell numeric className="font-semibold">
              <MoneyText minor={tr.send.minor} currency={tr.send.currency} />
            </TableCell>
            {compact ? null : (
              <TableCell numeric>
                <MoneyText minor={tr.receive.minor} currency={tr.receive.currency} />
              </TableCell>
            )}
            {compact ? null : (
              <TableCell className="text-muted-foreground">{t(PAY_IN[tr.payInMethod])}</TableCell>
            )}
            <TableCell>
              <StatusChip tone={tr.staffStatus.tone}>
                {staffStatusText(tr.staffStatus.label)}
              </StatusChip>
            </TableCell>
            <TableCell className="text-muted-foreground">{formatWhen(tr.createdAt, now)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
