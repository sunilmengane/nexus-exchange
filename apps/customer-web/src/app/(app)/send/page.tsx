// story: C7-01..C7-07 · screen: W02 (docs/mockups/screens/W02-send-money.png)
// Server component: loads recipients, allowance, wallet, corridor and the G-01 disclosure, then
// hands them to the client form. ?amount= and ?to= prefill from Home (quick-send, C7-01).
import { parseAmountInput } from '@nexus/core';
import { t } from '@nexus/i18n';
import { Card, EmptyState, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { SendMoneyForm } from '../../../components/send/send-money-form';
import { getLimits, listWallets } from '../../../lib/api/account-source';
import { getCustomerApi } from '../../../lib/api/customer-api';
import { getKycOrNull } from '../../../lib/api/kyc-source';
import { nextKycPath } from '../../../lib/kyc/wizard';
import { listRecipients } from '../../../lib/api/recipients-source';

export const metadata: Metadata = { title: t('customer.nav.send') };
export const dynamic = 'force-dynamic';

const CORRIDOR = 'GB-NG-BANK';

export default async function SendPage({
  searchParams,
}: {
  searchParams: Promise<{ amount?: string; to?: string }>;
}) {
  // C3-01: Send opens once the customer is verified; before that, their next KYC step or Home (M07).
  // When the status cannot be read, Send stays closed: Home says why.
  const kyc = await getKycOrNull();
  if (!kyc?.canSend) redirect((kyc && nextKycPath(kyc)) ?? '/home');
  const api = getCustomerApi();
  const [params, recipients, limits, wallets, corridors, tenant] = await Promise.all([
    searchParams,
    listRecipients(),
    getLimits(),
    listWallets(),
    api.listCorridors(),
    api.getTenantConfig(),
  ]);
  const corridor = corridors.find((c) => c.code === CORRIDOR);
  // C7-05: only verified recipients can be paid; others are listed (with status) on W03.
  const sendable = recipients.filter((r) => r.customerStatus.canSend);
  const wallet = wallets.find((w) => w.currency === 'GBP');
  // Prefill only values that are valid; anything else is ignored rather than trusted.
  const amountText =
    params.amount && parseAmountInput(params.amount, 'GBP') !== null ? params.amount : '';
  const recipientId = sendable.some((r) => r.id === params.to) ? (params.to ?? '') : '';

  return (
    <>
      <PageHeader title={t('send.title')} description={t('send.description')} />
      {!corridor ? (
        <Card>
          <EmptyState title={t('send.unavailable.title')} body={t('send.unavailable.body')} />
        </Card>
      ) : (
        <SendMoneyForm
          recipients={sendable}
          corridor={corridor}
          remaining={limits.remaining}
          walletBalance={wallet?.available ?? null}
          disclosure={tenant.principalDisclosure}
          prefill={{ amountText, recipientId }}
        />
      )}
    </>
  );
}
