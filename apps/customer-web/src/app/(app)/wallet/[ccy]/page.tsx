// story: C9-05 · screens W05, M21 ("Wallet activity") · One wallet's movements, newest first, from
// the ledger; "Show older" follows the API cursor, so every page has its own URL.
import { isWalletCurrency } from '@nexus/core';
import { t } from '@nexus/i18n';
import { Button, Card, EmptyState, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { notFound } from 'next/navigation';
import { WalletActivityTable } from '../../../../components/wallet/wallet-activity';
import { listWalletActivity } from '../../../../lib/api/wallet-source';

export const metadata: Metadata = { title: t('wallet.activity.title') };
export const dynamic = 'force-dynamic';

export default async function WalletActivityPage({
  params,
  searchParams,
}: {
  params: Promise<{ ccy: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ccy = (await params).ccy.toUpperCase();
  if (!isWalletCurrency(ccy)) notFound();
  const raw = (await searchParams).cursor;
  const cursor = typeof raw === 'string' && raw.length <= 200 ? raw : null;
  const page = await listWalletActivity(ccy, cursor);
  const title = t('wallet.activity.pageTitle', { currency: ccy });
  return (
    <>
      <PageHeader
        title={title}
        actions={
          <Button asChild variant="ghost">
            <NextLink href="/wallet">{t('wallet.activity.back')}</NextLink>
          </Button>
        }
      />
      <Card>
        {page.data.length === 0 ? (
          <EmptyState
            title={t('wallet.activity.empty.title')}
            body={t('wallet.activity.empty.body')}
          />
        ) : (
          <WalletActivityTable movements={page.data} now={new Date()} caption={title} />
        )}
        {page.nextCursor ? (
          <div className="mt-3 flex justify-center">
            <Button asChild variant="outline">
              <NextLink href={`/wallet/${ccy}?cursor=${encodeURIComponent(page.nextCursor)}`}>
                {t('wallet.activity.more')}
              </NextLink>
            </Button>
          </div>
        ) : null}
      </Card>
    </>
  );
}
