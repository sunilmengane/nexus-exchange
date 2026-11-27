// story: T3-01 · screen: T02 (docs/mockups/screens/T02-transactions.png)
// Reference, customer, recipient, amounts, pay-in method, staff status (07 §1.1 via staffStatus,
// rule 12 / OQ-61) and when. Rows link to the transfer detail once T3-02 exists.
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
} from '@nexus/ui';
import type { TenantTransfer } from '../../lib/api/schemas';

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
}: {
  transfers: readonly TenantTransfer[];
  now: Date;
}) {
  return (
    <Table aria-label={t('console.nav.transactions')}>
      <TableHeader>
        <TableRow>
          <TableHead>{t('console.tx.reference')}</TableHead>
          <TableHead>{t('console.tx.customer')}</TableHead>
          <TableHead>{t('console.tx.recipient')}</TableHead>
          <TableHead numeric>{t('console.tx.sent')}</TableHead>
          <TableHead numeric>{t('console.tx.recipientGets')}</TableHead>
          <TableHead>{t('console.tx.paidBy')}</TableHead>
          <TableHead>{t('console.tx.status')}</TableHead>
          <TableHead>{t('console.tx.created')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {transfers.map((tr) => (
          <TableRow key={tr.id}>
            <TableCell className="font-semibold">{tr.ref}</TableCell>
            <TableCell className="min-w-44 whitespace-normal">
              <div className="flex items-center gap-2">
                <InitialsAvatar
                  name={tr.customer.name}
                  tone="warning"
                  className="size-7 text-[11px]"
                />
                <span>
                  {tr.customer.name}{' '}
                  <span className="text-muted-foreground text-xs font-semibold">
                    ({tr.customer.country})
                  </span>
                </span>
              </div>
            </TableCell>
            <TableCell className="text-muted-foreground min-w-48 whitespace-normal">
              {tr.recipient.name}{' '}
              <span className="text-xs font-semibold">({tr.recipient.country})</span> ·{' '}
              {tr.recipient.bankName}
            </TableCell>
            <TableCell numeric className="font-semibold">
              <MoneyText minor={tr.send.minor} currency={tr.send.currency} />
            </TableCell>
            <TableCell numeric>
              <MoneyText minor={tr.receive.minor} currency={tr.receive.currency} />
            </TableCell>
            <TableCell className="text-muted-foreground">{t(PAY_IN[tr.payInMethod])}</TableCell>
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
