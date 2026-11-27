// story: C6-01 · screen: W03 (docs/mockups/screens/W03-recipients.png)
// "Add recipient" (C6-02: bank account + name check) arrives with its own story; no dead button here.
import { t } from '@nexus/i18n';
import { PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import { RecipientList } from '../../../components/recipients/recipient-list';
import { getCustomerApi } from '../../../lib/api/customer-api';

export const metadata: Metadata = { title: t('customer.nav.recipients') };
export const dynamic = 'force-dynamic';

export default async function RecipientsPage() {
  const recipients = await getCustomerApi().listRecipients();
  return (
    <>
      <PageHeader
        title={t('customer.nav.recipients')}
        description={t('recipients.description', { count: String(recipients.length) })}
      />
      <RecipientList recipients={recipients} />
    </>
  );
}
