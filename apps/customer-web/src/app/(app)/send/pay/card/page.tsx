// story: C8-02, C8-05, C8-06 · screen: W06, M24, M25 (docs/mockups/screens/W06-pay-by-card.png)
// Pay by card for a transfer waiting for payment. ?transfer= is the transfer, ?total= its total in
// GBP minor units and ?to= the recipient's name, both for display only: the API charges the
// transfer's own total and refuses anything else. Without card configuration (cards switched off or
// the API not configured) it offers Pay by bank instead (EC-PI-15).
import { isAmountMinorString } from '../../../../../lib/pay/params';
import { t } from '@nexus/i18n';
import { Button, Card, EmptyState, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { CardPaymentForm } from '../../../../../components/pay/card-payment-form';
import { getCustomerApi } from '../../../../../lib/api/customer-api';
import { getCardConfig, listSavedCards } from '../../../../../lib/api/cards-source';

export const metadata: Metadata = { title: t('card.title') };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function PayByCardPage({
  searchParams,
}: {
  searchParams: Promise<{ transfer?: string; total?: string; to?: string }>;
}) {
  const params = await searchParams;
  const transferId = params.transfer && UUID.test(params.transfer) ? params.transfer : null;
  const total = params.total && isAmountMinorString(params.total) ? params.total : null;
  const recipientName = (params.to ?? '').slice(0, 80);
  const [config, savedCards, profile] = await Promise.all([
    getCardConfig(),
    listSavedCards(),
    getCustomerApi().getProfile(),
  ]);
  // Pay by bank is offered on the transfer page (M15) and in the locked panel on /send (W02).
  const payByBankHref = transferId ? `/transfers/${transferId}` : '/send';

  return (
    <>
      <PageHeader
        title={t('card.title')}
        description={recipientName ? t('card.subtitle', { name: recipientName }) : undefined}
      />
      {!transferId || !total || !config ? (
        <Card>
          <EmptyState title={t('card.unavailable.title')} body={t('card.unavailable.body')} />
          <div className="mt-4 flex justify-center">
            <Button asChild>
              <NextLink href={payByBankHref}>{t('card.payByBank')}</NextLink>
            </Button>
          </div>
        </Card>
      ) : (
        <CardPaymentForm
          transferId={transferId}
          totalMinor={total}
          recipientName={recipientName}
          savedCards={savedCards}
          defaultName={`${profile.firstName} ${profile.lastName}`}
          payByBankHref={payByBankHref}
          doneHref={`/transfers/${transferId}`}
        />
      )}
    </>
  );
}
