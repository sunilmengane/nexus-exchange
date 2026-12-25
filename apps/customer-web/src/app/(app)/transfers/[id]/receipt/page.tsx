// story: C11-03 · screen: M16 (docs/mockups/screens/M16-delivered.png) · BR-TX-02
// The receipt of a delivered transfer, from GET /v1/customer/transfers/{id}/receipt. Anything else
// (not delivered, unknown, someone else's) is the transfer not-found page, whatever its state (rule 12).
import { t } from '@nexus/i18n';
import { Button, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { notFound } from 'next/navigation';
import { Receipt } from '../../../../../components/transfers/receipt';
import { getCustomerApi } from '../../../../../lib/api/customer-api';
import { getReceipt } from '../../../../../lib/api/transfers-source';

export const metadata: Metadata = { title: t('receipt.title') };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ReceiptPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [receipt, tenant] = await Promise.all([
    UUID.test(id) ? getReceipt(id) : null,
    getCustomerApi().getTenantConfig(),
  ]);
  if (!receipt) notFound();
  return (
    <>
      <PageHeader
        title={t('receipt.title')}
        actions={
          <Button asChild variant="outline" className="print:hidden">
            <NextLink href={`/transfers/${receipt.id}`}>{t('receipt.back')}</NextLink>
          </Button>
        }
      />
      <Receipt receipt={receipt} tenant={tenant} />
    </>
  );
}
