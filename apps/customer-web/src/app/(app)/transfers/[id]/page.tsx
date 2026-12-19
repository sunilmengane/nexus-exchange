// story: C11-02 · screen: M15, M16 (docs/mockups/screens/M15-track.png, M16-delivered.png)
// Track one transfer. Server-rendered from GET /v1/customer/transfers/{id}; while the state can
// still change the page re-reads itself.
import { t } from '@nexus/i18n';
import { Button, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { notFound } from 'next/navigation';
import { AutoRefresh } from '../../../../components/transfers/auto-refresh';
import { Tracking } from '../../../../components/transfers/tracking';
import { getTransfer } from '../../../../lib/api/transfers-source';

export const metadata: Metadata = { title: t('track.title') };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function TrackPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const transfer = UUID.test(id) ? await getTransfer(id) : null;
  if (!transfer) notFound();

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
      <Tracking transfer={transfer} now={new Date()} />
      <AutoRefresh active={!transfer.customerStatus.terminal} />
    </>
  );
}
