// story: C9-05 · screens W05, M21 · "Wallet activity": what each movement was, when, what for, and
// the amount (money in green with +, money out with −). From the ledger through the API (10 §5).
import { formatMoney } from '@nexus/core';
import { t, type MessageKey } from '@nexus/i18n';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@nexus/ui';
import NextLink from 'next/link';
import type { WalletMovement } from '../../lib/api/wallet-source';
import { formatWhen } from '../../lib/format';

const KIND: Record<WalletMovement['kind'], MessageKey> = {
  TOP_UP: 'wallet.movement.TOP_UP',
  TRANSFER_PAYMENT: 'wallet.movement.TRANSFER_PAYMENT',
  REFUND: 'wallet.movement.REFUND',
  WITHDRAWAL: 'wallet.movement.WITHDRAWAL',
  CONVERSION: 'wallet.movement.CONVERSION',
  ADJUSTMENT: 'wallet.movement.ADJUSTMENT',
  OTHER: 'wallet.movement.OTHER',
};

export const movementText = (m: Pick<WalletMovement, 'kind'>) => t(KIND[m.kind]);

/** "+£10.00" or "−£10.00" (a real minus sign), exact from minor units (BR-MN-04). */
export const signedAmount = (m: Pick<WalletMovement, 'direction' | 'amount'>) =>
  `${m.direction === 'IN' ? '+' : '\u2212'}${formatMoney(m.amount)}`;

export function MovementReference({ m }: { m: WalletMovement }) {
  if (m.reference.type !== 'transfer') return null;
  return (
    <NextLink href={`/transfers/${m.reference.id}`} className="hover:underline">
      {t('wallet.activity.viewTransfer')}
    </NextLink>
  );
}

export function WalletActivityTable({
  movements,
  now,
  caption,
}: {
  movements: readonly WalletMovement[];
  now: Date;
  caption: string;
}) {
  return (
    <Table aria-label={caption}>
      <TableHeader>
        <TableRow>
          <TableHead>{t('wallet.activity.column.what')}</TableHead>
          <TableHead>{t('wallet.activity.column.date')}</TableHead>
          <TableHead>{t('wallet.activity.column.reference')}</TableHead>
          <TableHead numeric>{t('wallet.activity.column.amount')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {movements.map((m) => (
          <TableRow key={m.id}>
            <TableCell className="font-semibold">{movementText(m)}</TableCell>
            <TableCell className="text-muted-foreground">{formatWhen(m.at, now)}</TableCell>
            <TableCell className="text-muted-foreground">
              <MovementReference m={m} />
            </TableCell>
            <TableCell
              numeric
              className={m.direction === 'IN' ? 'text-success font-semibold' : 'font-semibold'}
            >
              <span className="tabular-nums">{signedAmount(m)}</span>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
