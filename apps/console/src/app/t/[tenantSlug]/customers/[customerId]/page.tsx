// story: T2-02 · screen: T04 (docs/mockups/screens/T04-customer.png)
// Customer 360: header with the summary, then tabs. Overview and Transfers are here; Documents,
// Timeline and Notes follow (T2-02, T2-07), as do the actions (T2-03 freeze, T2-04 reset MFA).
// Tabs are links (`?tab=`) so every view has a URL and works without JavaScript.
import { t, type MessageKey } from '@nexus/i18n';
import { Card, EmptyState, cn } from '@nexus/ui';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { notFound } from 'next/navigation';
import { ChevronLeft } from 'lucide-react';
import { CustomerHeader } from '../../../../../components/customers/customer-header';
import { CustomerOverview } from '../../../../../components/customers/customer-overview';
import { TransactionsTable } from '../../../../../components/transactions/transactions-table';
import { getTenantApi } from '../../../../../lib/api/tenant-api';
import { listHref, parseId } from '../../../../../lib/list-params';

export const dynamic = 'force-dynamic';

const TABS = ['overview', 'transfers'] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, MessageKey> = {
  overview: 'console.c360.tab.overview',
  transfers: 'console.c360.tab.transfers',
};

type Props = {
  params: Promise<{ tenantSlug: string; customerId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

async function load(customerId: string) {
  const id = parseId(customerId);
  return id ? getTenantApi().getCustomer(id) : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const customer = await load((await params).customerId);
  return { title: customer?.name ?? t('console.nav.customers') };
}

export default async function CustomerPage({ params, searchParams }: Props) {
  const [{ tenantSlug, customerId }, raw] = await Promise.all([params, searchParams]);
  const customer = await load(customerId);
  if (!customer) notFound();
  const tab: Tab = TABS.find((x) => x === raw.tab) ?? 'overview';
  const path = `/t/${tenantSlug}/customers/${customer.id}`;
  const now = new Date();
  const transfers =
    tab === 'transfers'
      ? await getTenantApi().listTransfers({ customerId: customer.id, limit: 50 })
      : null;

  return (
    <>
      <NextLink
        href={`/t/${tenantSlug}/customers`}
        className="bg-card hover:bg-muted mb-3 inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-sm font-semibold"
      >
        <ChevronLeft className="size-4" aria-hidden="true" />
        {t('console.c360.back')}
      </NextLink>
      <CustomerHeader customer={customer} now={now} />
      <nav aria-label={t('console.c360.sections')} className="mb-4 flex gap-1 border-b">
        {TABS.map((x) => (
          <NextLink
            key={x}
            href={x === 'overview' ? path : `${path}?tab=${x}`}
            aria-current={x === tab ? 'page' : undefined}
            className={cn(
              '-mb-px border-b-2 px-4 py-2.5 text-[15px] font-semibold',
              x === tab
                ? 'border-primary text-primary'
                : 'text-muted-foreground hover:text-foreground border-transparent',
            )}
          >
            {t(TAB_LABEL[x])}
          </NextLink>
        ))}
      </nav>
      {tab === 'overview' ? <CustomerOverview customer={customer} now={now} /> : null}
      {transfers ? (
        <Card className="p-0">
          {transfers.data.length === 0 ? (
            <EmptyState title={t('console.c360.transfersNone')} />
          ) : (
            <TransactionsTable
              transfers={transfers.data}
              now={now}
              compact
              hrefFor={(id) =>
                listHref(`/t/${tenantSlug}/transactions`, {}, { key: 'transfer', id })
              }
            />
          )}
        </Card>
      ) : null}
    </>
  );
}
