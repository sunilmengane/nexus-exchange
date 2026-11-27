// story: C7-01..C7-07 · screen: W02 (docs/mockups/screens/W02-send-money.png)
// Server component: loads recipients, allowance, wallet, corridor and the G-01 disclosure, then
// hands them to the client form. ?amount= and ?to= prefill from Home (quick-send, C7-01).
import { parseAmountInput } from '@nexus/core';
import { t } from '@nexus/i18n';
import { Card, EmptyState, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import { SendMoneyForm } from '../../../components/send/send-money-form';
import { getCustomerApi } from '../../../lib/api/customer-api';

export const metadata: Metadata = { title: t('customer.nav.send') };
export const dynamic = 'force-dynamic';

const CORRIDOR = 'GB-NG-BANK';

export default async function SendPage({
  searchParams,
}: {
  searchParams: Promise<{ amount?: string; to?: string }>;
}) {
  const api = getCustomerApi();
  const [params, recipients, limits, wallets, corridors, tenant] = await Promise.all([
    searchParams,
    api.listRecipients(),
    api.getLimits(),
    api.listWallets(),
    api.listCorridors(),
    api.getTenantConfig(),
  ]);
  const corridor = corridors.find((c) => c.code === CORRIDOR);
  const wallet = wallets.find((w) => w.currency === 'GBP');
  // Prefill only values that are valid; anything else is ignored rather than trusted.
  const amountText =
    params.amount && parseAmountInput(params.amount, 'GBP') !== null ? params.amount : '';
  const recipientId = recipients.some((r) => r.id === params.to) ? (params.to ?? '') : '';

  return (
    <>
      <PageHeader title={t('send.title')} description={t('send.description')} />
      {!corridor ? (
        <Card>
          <EmptyState title={t('send.unavailable.title')} body={t('send.unavailable.body')} />
        </Card>
      ) : (
        <SendMoneyForm
          recipients={recipients}
          corridor={corridor}
          remaining={limits.remaining}
          walletBalance={wallet?.balance ?? null}
          disclosure={tenant.principalDisclosure}
          prefill={{ amountText, recipientId }}
        />
      )}
    </>
  );
}
