// story: C7-09, C11-04 · screen: M19 (docs/mockups/screens/M19-rate-expired.png) · BR-QT-06, BR-TR-12
// Rate lock ran out. Without ?transfer= the countdown ended before paying: nothing was taken, get a
// new rate. With ?transfer= the customer's money arrived after the lock and the rate moved: the
// API's offer (today's price) with Accept and Refund, shown only while the API's actions allow them.
import { t } from '@nexus/i18n';
import { Button, Card, EmptyState, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { RequoteChoice } from '../../../../components/transfers/requote-choice';
import { getRequoteOffer } from '../../../../lib/api/requote-source';
import { getTransfer } from '../../../../lib/api/transfers-source';

export const metadata: Metadata = { title: t('requote.pageTitle') };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function RateExpiredPage({
  searchParams,
}: {
  searchParams: Promise<{ transfer?: string }>;
}) {
  const { transfer: transferParam } = await searchParams;
  const id = transferParam && UUID.test(transferParam) ? transferParam : null;
  const transfer = id ? await getTransfer(id) : null;
  // A failed payout's REFUND (next to CORRECT_RECIPIENT) is answered on M20, not here.
  const answerable =
    transfer?.actions.includes('ACCEPT_REQUOTE') ||
    (transfer?.actions.includes('REFUND') && !transfer.actions.includes('CORRECT_RECIPIENT'));
  const offer = id && answerable ? await getRequoteOffer(id) : null;

  return (
    <>
      <PageHeader title={t('requote.pageTitle')} />
      {id && transfer && answerable && offer ? (
        <RequoteChoice
          transferId={id}
          recipientName={transfer.recipient.name}
          offer={offer}
          actions={transfer.actions}
        />
      ) : (
        <Card>
          {id ? (
            <EmptyState title={t('requote.gone.title')} body={t('requote.gone.body')} />
          ) : (
            <EmptyState title={t('requote.expired.title')} body={t('requote.expired.body')} />
          )}
          <div className="mt-4 flex justify-center">
            <Button asChild>
              <NextLink href={id ? `/transfers/${id}` : '/send'}>
                {id ? t('requote.gone.back') : t('send.locked.newQuote')}
              </NextLink>
            </Button>
          </div>
        </Card>
      )}
    </>
  );
}
