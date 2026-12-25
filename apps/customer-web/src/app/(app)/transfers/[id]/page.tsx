// story: C11-02, C11-04 · screen: M15, M16, M20 (docs/mockups/screens/M15-track.png, M16-delivered.png, M20-payout-failed.png)
// Track one transfer. Server-rendered from GET /v1/customer/transfers/{id}; while the state can
// still change the page re-reads itself.
import { t } from '@nexus/i18n';
import { Button, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { notFound } from 'next/navigation';
import { AutoRefresh } from '../../../../components/transfers/auto-refresh';
import { PayoutFailedChoice } from '../../../../components/transfers/payout-failed-choice';
import { Tracking } from '../../../../components/transfers/tracking';
import { listRecipients } from '../../../../lib/api/recipients-source';
import { correctionRecipientIds, getTransfer } from '../../../../lib/api/transfers-source';

export const metadata: Metadata = { title: t('track.title') };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function TrackPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const transfer = UUID.test(id) ? await getTransfer(id) : null;
  if (!transfer) notFound();
  // M20: the choices after a payout that failed or came back come from the API's actions (rule 14).
  const failed = transfer.actions.includes('CORRECT_RECIPIENT');
  // Only recipients that can take this payout (same currency, payout method and country, not the
  // one that failed): the API decides, with the same checks the choice itself runs (OQ-88 o).
  const [saved, usableIds] = failed
    ? await Promise.all([listRecipients(), correctionRecipientIds(transfer.id)])
    : [[], null];
  const recipients = usableIds ? saved.filter((r) => usableIds.includes(r.id)) : saved;

  return (
    <>
      <PageHeader
        title={t('track.title')}
        actions={
          <Button asChild variant="outline">
            <NextLink href="/transfers">{t('track.back')}</NextLink>
          </Button>
        }
      />
      <div className="flex max-w-[560px] flex-col gap-3.5">
        {failed ? (
          <PayoutFailedChoice
            transferId={transfer.id}
            recipients={recipients}
            actions={transfer.actions}
          />
        ) : null}
        <Tracking transfer={transfer} now={new Date()} />
      </div>
      <AutoRefresh active={!transfer.customerStatus.terminal} />
    </>
  );
}
