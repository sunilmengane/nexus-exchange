// story: C11-01 · screens: W01 (recent transfers), W04 (activity). One table so both screens show a
// transfer the same way: recipient, reference, amounts, customer status (07 §1.1) and when.
import { t } from '@nexus/i18n';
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
import type { CustomerTransfer } from '../../lib/api/schemas';
import { formatWhen } from '../../lib/format';
import { statusText } from '../../lib/status';

export function TransferTable({
  transfers,
  now,
  caption,
}: {
  transfers: readonly CustomerTransfer[];
  now: Date;
  /** Accessible name of the table, e.g. "Recent transfers". */
  caption: string;
}) {
  return (
    <Table aria-label={caption}>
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
        {transfers.map((tr) => (
          <TableRow key={tr.id}>
            <TableCell>
              <div className="flex items-center gap-2.5">
                <InitialsAvatar name={tr.recipient.name} tone="info" />
                <div>
                  <p className="font-semibold">
                    <NextLink href={`/transfers/${tr.id}`} className="hover:underline">
                      {tr.recipient.name}
                    </NextLink>{' '}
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
            <TableCell className="text-muted-foreground">{formatWhen(tr.createdAt, now)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
