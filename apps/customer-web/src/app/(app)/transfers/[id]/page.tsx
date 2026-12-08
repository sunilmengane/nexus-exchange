// story: C11-02, C7-08 · screen: M15 (track transfer) · rule 12: the customer sees the customer status
// only. After paying by bank the customer lands here; the status moves when the bank's answer
// arrives by webhook (BR-PI-05).
import { formatMoney } from '@nexus/core';
import { t } from '@nexus/i18n';
import { Card, PageHeader, StatusChip } from '@nexus/ui';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { StatusRefresher } from '../../../../components/transfers/status-refresher';
import { getTransfer } from '../../../../lib/api/transfers-source';
import { statusText } from '../../../../lib/status';

export const metadata: Metadata = { title: t('transfer.track.title') };
export const dynamic = 'force-dynamic';

export default async function TrackTransferPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const transfer = await getTransfer(id);
  if (!transfer) notFound();
  const moving = !transfer.customerStatus.terminal && !transfer.customerStatus.needsCustomer;
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('transfer.track.title')}
        description={t('send.locked.reference', { ref: transfer.ref })}
      />
      <Card className="flex flex-col gap-3 p-5" aria-live="polite">
        <div>
          <StatusChip tone={transfer.customerStatus.tone}>{statusText(transfer)}</StatusChip>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
          <dt className="text-muted-foreground">{t('transfer.column.recipient')}</dt>
          <dd>{transfer.recipient.name}</dd>
          <dt className="text-muted-foreground">{t('transfer.column.youSent')}</dt>
          <dd>{formatMoney(transfer.send)}</dd>
          <dt className="text-muted-foreground">{t('transfer.column.theyGot')}</dt>
          <dd>{formatMoney(transfer.receive)}</dd>
        </dl>
      </Card>
      <StatusRefresher active={moving} />
    </div>
  );
}
