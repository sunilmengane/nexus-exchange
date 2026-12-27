// story: C9-05, C12-01 · screens W05, M21 · 10 §5 · rule 12 · The monthly statement, made to print
// (the browser saves it as a PDF; a server-made PDF waits for OQ-270): per wallet the opening and
// closing balance and every movement, then the month's transfers with their customer status only.
import { formatMoney } from '@nexus/core';
import { hasMessage, t } from '@nexus/i18n';
import {
  Card,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@nexus/ui';
import type { Statement } from '../../lib/api/wallet-source';
import { movementText, signedAmount } from './wallet-activity';

const LONDON = 'Europe/London';
const dateTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: LONDON,
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});
const longDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: LONDON,
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

/** "November 2026" for "2026-11". */
export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
  }).format(new Date(Date.UTC(y, m - 1, 15)));
}

const statusText = (label: string) => {
  const key = `transfer.status.${label}`;
  return hasMessage(key) ? t(key) : t('transfer.status.processing');
};

export function StatementView({ statement }: { statement: Statement }) {
  // The period ends the moment the next month starts; show the last day.
  const lastDay = new Date(new Date(statement.to).getTime() - 1);
  return (
    <div className="flex flex-col gap-3.5">
      <p className="text-muted-foreground text-sm">
        {t('statement.period', {
          from: longDate.format(new Date(statement.from)),
          to: longDate.format(lastDay),
        })}
      </p>
      {statement.wallets.map((w) => (
        <Card key={w.currency} aria-labelledby={`stmt-${w.currency}`} role="region">
          <CardTitle id={`stmt-${w.currency}`} className="text-base">
            {t('statement.wallet', { currency: w.currency })}
          </CardTitle>
          <dl className="mt-3 grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
            {(
              [
                ['statement.opening', w.opening],
                ['statement.moneyIn', w.moneyIn],
                ['statement.moneyOut', w.moneyOut],
                ['statement.closing', w.closing],
              ] as const
            ).map(([key, money]) => (
              <div key={key}>
                <dt className="text-muted-foreground">{t(key)}</dt>
                <dd className="font-semibold tabular-nums">{formatMoney(money)}</dd>
              </div>
            ))}
          </dl>
          {w.movements.length === 0 ? (
            <p className="text-muted-foreground mt-3 text-sm">{t('statement.noMovements')}</p>
          ) : (
            <Table aria-label={t('statement.wallet', { currency: w.currency })} className="mt-3">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('wallet.activity.column.date')}</TableHead>
                  <TableHead>{t('wallet.activity.column.what')}</TableHead>
                  <TableHead numeric>{t('wallet.activity.column.amount')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {w.movements.map((m) => (
                  <TableRow key={m.id}>
                    <TableCell>{dateTime.format(new Date(m.at))}</TableCell>
                    <TableCell>{movementText(m)}</TableCell>
                    <TableCell numeric className="tabular-nums">
                      {signedAmount(m)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Card>
      ))}
      <Card role="region" aria-labelledby="stmt-transfers">
        <CardTitle id="stmt-transfers" className="text-base">
          {t('statement.transfers')}
        </CardTitle>
        {statement.transfers.length === 0 ? (
          <p className="text-muted-foreground mt-3 text-sm">{t('statement.noTransfers')}</p>
        ) : (
          <Table aria-label={t('statement.transfers')} className="mt-3">
            <TableHeader>
              <TableRow>
                <TableHead>{t('wallet.activity.column.date')}</TableHead>
                <TableHead>{t('transfer.column.reference')}</TableHead>
                <TableHead>{t('transfer.column.recipient')}</TableHead>
                <TableHead numeric>{t('transfer.column.youSent')}</TableHead>
                <TableHead numeric>{t('transfer.column.theyGot')}</TableHead>
                <TableHead>{t('transfer.column.status')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {statement.transfers.map((tr) => (
                <TableRow key={tr.id}>
                  <TableCell>{dateTime.format(new Date(tr.createdAt))}</TableCell>
                  <TableCell>{tr.ref}</TableCell>
                  <TableCell>{tr.recipientName}</TableCell>
                  <TableCell numeric className="tabular-nums">
                    {formatMoney(tr.send)}
                  </TableCell>
                  <TableCell numeric className="tabular-nums">
                    {formatMoney(tr.receive)}
                  </TableCell>
                  <TableCell>{statusText(tr.statusLabel)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
      <p className="text-muted-foreground text-xs">{t('statement.fromLedger')}</p>
    </div>
  );
}
