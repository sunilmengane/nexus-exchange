// story: C6-02 · screen: M10 (docs/mockups/screens/M10-new-recipient.png), M18
// Add a Nigerian bank recipient. Banks come from the API's directory; without the API (local work
// without it) the page says adding is not available rather than offering a form that cannot save.
import { t } from '@nexus/i18n';
import { EmptyState, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { ChevronLeft } from 'lucide-react';
import { NewRecipientForm } from '../../../../components/recipients/new-recipient-form';
import { listBanks } from '../../../../lib/api/recipients-source';

export const metadata: Metadata = { title: t('recipients.new.title') };
export const dynamic = 'force-dynamic';

export default async function NewRecipientPage() {
  const banks = await listBanks();
  return (
    <>
      <NextLink
        href="/recipients"
        className="bg-card hover:bg-muted mb-3 inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-sm font-semibold"
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
        {t('recipients.back')}
      </NextLink>
      <PageHeader title={t('recipients.new.title')} />
      {banks.length === 0 ? (
        <EmptyState title={t('recipients.new.unavailableService')} />
      ) : (
        <NewRecipientForm banks={banks} />
      )}
    </>
  );
}
