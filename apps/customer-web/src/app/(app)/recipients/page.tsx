// story: C6-01 · screen: W03 (docs/mockups/screens/W03-recipients.png)
// "Add recipient" (C6-02) opens M10; it needs the API (bank directory and the name check).
import { t } from '@nexus/i18n';
import { Button, PageHeader } from '@nexus/ui';
import { Plus } from 'lucide-react';
import NextLink from 'next/link';
import type { Metadata } from 'next';
import { RecipientList } from '../../../components/recipients/recipient-list';
import { listRecipients } from '../../../lib/api/recipients-source';

export const metadata: Metadata = { title: t('customer.nav.recipients') };
export const dynamic = 'force-dynamic';

export default async function RecipientsPage() {
  const recipients = await listRecipients();
  return (
    <>
      <PageHeader
        title={t('customer.nav.recipients')}
        description={t('recipients.description', { count: String(recipients.length) })}
        actions={
          process.env.NEXUS_API_URL ? (
            <Button asChild>
              <NextLink href="/recipients/new">
                <Plus className="size-4" aria-hidden="true" />
                {t('recipients.add')}
              </NextLink>
            </Button>
          ) : undefined
        }
      />
      <RecipientList recipients={recipients} />
    </>
  );
}
