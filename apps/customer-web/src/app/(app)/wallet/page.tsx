// story: C9-01, C9-08 · screen: W05 (docs/mockups/screens/W05-wallet.png)
// Server component: balances from GET /v1/customer/wallets. Statements and wallet activity
// (C9-05), saved cards (C8-02) and "Add money" (C9-02) arrive with their own stories.
import { t } from '@nexus/i18n';
import { Card, EmptyState, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import { WalletBalances } from '../../../components/wallet/wallet-balances';
import { listWallets } from '../../../lib/api/account-source';

export const metadata: Metadata = { title: t('customer.nav.wallet') };
export const dynamic = 'force-dynamic';

export default async function WalletPage() {
  const wallets = await listWallets();
  return (
    <>
      <PageHeader title={t('customer.nav.wallet')} description={t('wallet.description')} />
      {wallets.length === 0 ? (
        <Card>
          <EmptyState title={t('wallet.unavailable.title')} body={t('wallet.unavailable.body')} />
        </Card>
      ) : (
        <WalletBalances wallets={wallets} />
      )}
    </>
  );
}
