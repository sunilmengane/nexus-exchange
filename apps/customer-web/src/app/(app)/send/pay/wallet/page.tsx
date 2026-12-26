// story: C9-07, C7-08 · screen: M23 (docs/mockups/screens/M23-pay-from-wallet.png)
// Pay a transfer from the GBP wallet. ?transfer= is the transfer, ?total= its total in GBP minor units
// and ?to= the recipient's name, for display only: the API charges the transfer's own total from the
// wallet's available balance, and refuses anything else. Without a GBP wallet it offers a top-up.
import { t } from '@nexus/i18n';
import { Button, Card, EmptyState, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { WalletPayForm } from '../../../../../components/wallet/wallet-pay-form';
import { listWallets } from '../../../../../lib/api/account-source';
import { isAmountMinorString } from '../../../../../lib/pay/params';

export const metadata: Metadata = { title: t('walletPay.title') };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function PayFromWalletPage({
  searchParams,
}: {
  searchParams: Promise<{ transfer?: string; total?: string; to?: string }>;
}) {
  const params = await searchParams;
  const transferId = params.transfer && UUID.test(params.transfer) ? params.transfer : null;
  const total = params.total && isAmountMinorString(params.total) ? params.total : null;
  const recipientName = (params.to ?? '').slice(0, 80);
  const wallets = await listWallets();
  const gbp = wallets.find((w) => w.currency === 'GBP');
  return (
    <>
      <PageHeader
        title={t('walletPay.title')}
        description={recipientName ? t('walletPay.subtitle', { name: recipientName }) : undefined}
      />
      {!transferId || !total ? (
        <Card>
          <EmptyState
            title={t('walletPay.unavailable.title')}
            body={t('walletPay.unavailable.body')}
          />
          <div className="mt-4 flex justify-center">
            <Button asChild>
              <NextLink href="/transfers">{t('walletPay.back')}</NextLink>
            </Button>
          </div>
        </Card>
      ) : (
        <WalletPayForm
          transferId={transferId}
          totalMinor={total}
          availableMinor={(gbp?.available.minor ?? 0n).toString()}
          recipientName={recipientName}
        />
      )}
    </>
  );
}
