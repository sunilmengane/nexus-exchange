// story: C9-01, C9-05, C9-08 · screen: W05 (docs/mockups/screens/W05-wallet.png)
// Server component: balances from GET /v1/customer/wallets, the last four statements (C9-05,
// C12-01), the latest GBP wallet activity from the ledger and "Add money" (C9-02, /wallet/add).
// Saved cards (C8-02) arrive with their own story.
import { recentStatementMonths } from '@nexus/core';
import { t } from '@nexus/i18n';
import { Button, Card, CardTitle, EmptyState, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { StatementList } from '../../../components/wallet/statement-list';
import { WalletActivityTable } from '../../../components/wallet/wallet-activity';
import { WalletBalances } from '../../../components/wallet/wallet-balances';
import { listWallets } from '../../../lib/api/account-source';
import { listWalletActivity } from '../../../lib/api/wallet-source';

export const metadata: Metadata = { title: t('customer.nav.wallet') };
export const dynamic = 'force-dynamic';

const RECENT = 5;

export default async function WalletPage() {
  const wallets = await listWallets();
  if (wallets.length === 0) {
    return (
      <>
        <PageHeader title={t('customer.nav.wallet')} description={t('wallet.description')} />
        <Card>
          <EmptyState title={t('wallet.unavailable.title')} body={t('wallet.unavailable.body')} />
        </Card>
      </>
    );
  }
  const now = new Date();
  const activity = await listWalletActivity('GBP', null, RECENT);
  return (
    <>
      <PageHeader
        title={t('customer.nav.wallet')}
        description={t('wallet.description')}
        actions={
          <Button asChild>
            <NextLink href="/wallet/add">{t('topUp.title')}</NextLink>
          </Button>
        }
      />
      <WalletBalances wallets={wallets} />
      <div className="mt-3.5 grid gap-3.5 md:grid-cols-2">
        <Card>
          <CardTitle className="flex items-center text-base">
            <span className="flex-1">{t('statement.title')}</span>
            <NextLink href="/statements" className="text-primary text-sm font-semibold">
              {t('statement.all')}
            </NextLink>
          </CardTitle>
          <StatementList months={recentStatementMonths(now, 4)} />
        </Card>
      </div>
      <Card className="mt-3.5">
        <CardTitle className="flex items-center text-base">
          <span className="flex-1">{t('wallet.activity.title')}</span>
          {activity.data.length > 0 ? (
            <Button asChild variant="ghost" size="sm">
              <NextLink href="/wallet/GBP">{t('wallet.activity.view')}</NextLink>
            </Button>
          ) : null}
        </CardTitle>
        {activity.data.length === 0 ? (
          <EmptyState
            title={t('wallet.activity.empty.title')}
            body={t('wallet.activity.empty.body')}
          />
        ) : (
          <WalletActivityTable
            movements={activity.data}
            now={now}
            caption={t('wallet.activity.title')}
          />
        )}
      </Card>
    </>
  );
}
