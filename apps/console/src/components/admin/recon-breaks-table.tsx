// story: P13-02 · screen: S11 reconciliation breaks (docs/mockups/screens/S11-treasury-safeguarding.png)
// Break, source, what does not match, amount, age, and the action the API offers (rule 14). The
// Tenant column of the mockup is left out: v1 breaks come from the safeguarding bank, which has no
// tenant until the money is identified (OQ-96). The counterparty is never shown (it can be a name).
import { formatMoney } from '@nexus/core';
import { t } from '@nexus/i18n';
import {
  EmptyState,
  MoneyText,
  StatusChip,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@nexus/ui';
import type { ReconBreak } from '../../lib/api/recon-source';
import { PostToSuspense, type SuspenseAction } from './post-to-suspense';

const DAY_MS = 86_400_000;

/** Why only the override is offered (the API's overrideReasons). */
const OVERRIDE_REASON = {
  UNMATCHED_CANDIDATE: 'admin.recon.overrideReason.UNMATCHED_CANDIDATE',
  PAYIN_PROVIDER: 'admin.recon.overrideReason.PAYIN_PROVIDER',
} as const;

/** Whole days since the break was opened (10 §7: breaks are age-tracked). */
export function breakAge(openedAt: string, now: Date): string {
  const days = Math.floor((now.getTime() - Date.parse(openedAt)) / DAY_MS);
  if (days <= 0) return t('admin.recon.age.today');
  if (days === 1) return t('admin.recon.age.day');
  return t('admin.recon.age.days', { count: String(days) });
}

function what(b: ReconBreak): string {
  switch (b.type) {
    case 'UNMATCHED_LINE':
      return b.line?.direction === 'DEBIT'
        ? t('admin.recon.what.lineOut')
        : t('admin.recon.what.lineIn');
    case 'UNMATCHED_LEDGER':
      return t('admin.recon.what.ledger', { eventType: b.journal?.eventType ?? '' });
    case 'BALANCE_DIFFERENCE':
      return t('admin.recon.what.balance', { date: b.valueDate });
  }
}

export function ReconBreaksTable({
  breaks,
  now,
  action,
}: {
  breaks: readonly ReconBreak[];
  now: Date;
  action: SuspenseAction;
}) {
  if (breaks.length === 0) {
    return <EmptyState title={t('admin.recon.empty.title')} body={t('admin.recon.empty.body')} />;
  }
  return (
    <Table aria-label={t('admin.recon.title')}>
      <TableHeader>
        <TableRow>
          <TableHead>{t('admin.recon.col.break')}</TableHead>
          <TableHead>{t('admin.recon.col.source')}</TableHead>
          <TableHead>{t('admin.recon.col.what')}</TableHead>
          <TableHead numeric>{t('admin.recon.col.amount')}</TableHead>
          <TableHead>{t('admin.recon.col.age')}</TableHead>
          <TableHead>{t('admin.recon.col.actions')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {breaks.map((b) => (
          <TableRow key={b.id}>
            <TableCell className="font-semibold">{b.ref}</TableCell>
            <TableCell className="text-muted-foreground">{b.source.code}</TableCell>
            <TableCell className="min-w-64 whitespace-normal">
              <p>{what(b)}</p>
              {b.line?.reference ? (
                <p className="text-muted-foreground text-xs">
                  {t('admin.recon.reference', { reference: b.line.reference })}
                </p>
              ) : null}
              {b.actions.includes('POST_TO_SUSPENSE_OVERRIDE')
                ? b.overrideReasons.map((r) => (
                    <p key={r} className="text-muted-foreground text-xs">
                      {t(OVERRIDE_REASON[r])}
                    </p>
                  ))
                : null}
              {b.suspense ? (
                <p className="mt-1">
                  <StatusChip tone="warning">{t('admin.recon.inSuspense')}</StatusChip>
                </p>
              ) : null}
            </TableCell>
            <TableCell numeric className="font-semibold">
              <MoneyText minor={b.amount.amountMinor} currency={b.amount.currency} />
            </TableCell>
            <TableCell className="text-muted-foreground">{breakAge(b.openedAt, now)}</TableCell>
            <TableCell>
              {b.actions.includes('POST_TO_SUSPENSE') ||
              b.actions.includes('POST_TO_SUSPENSE_OVERRIDE') ? (
                <PostToSuspense
                  breakId={b.id}
                  override={!b.actions.includes('POST_TO_SUSPENSE')}
                  amount={formatMoney({
                    minor: BigInt(b.amount.amountMinor),
                    currency: b.amount.currency,
                  })}
                  action={action}
                />
              ) : null}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
