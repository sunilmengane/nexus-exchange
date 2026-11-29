// story: T2-01 · screen: T03 (docs/mockups/screens/T03-customers.png)
// The tenant's customers: chips (all, individuals, businesses, needs review, restricted) with counts,
// search by name, reference or exact email, cursor pagination. Emails arrive masked (rule 11).
import { t, type MessageKey } from '@nexus/i18n';
import { Button, Card, EmptyState, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { ListToolbar } from '../../../../components/list-toolbar';
import { CustomersTable } from '../../../../components/customers/customers-table';
import { customersSource } from '../../../../lib/api/customers-source';
import type { CustomerFilter } from '../../../../lib/api/tenant-api';
import { listHref, parseListQuery } from '../../../../lib/list-params';

export const metadata: Metadata = { title: t('console.nav.customers') };
export const dynamic = 'force-dynamic';

const PAGE_SIZE = 25;
const FILTERS = ['INDIVIDUAL', 'BUSINESS', 'NEEDS_REVIEW', 'RESTRICTED'] as const;
const CHIP: Partial<Record<CustomerFilter, MessageKey>> = {
  ALL: 'console.cust.filter.ALL',
  INDIVIDUAL: 'console.cust.filter.INDIVIDUAL',
  BUSINESS: 'console.cust.filter.BUSINESS',
  NEEDS_REVIEW: 'console.cust.filter.NEEDS_REVIEW',
  RESTRICTED: 'console.cust.filter.RESTRICTED',
};

function sameLondonMonth(a: Date, b: Date): boolean {
  const month = (d: Date) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/London',
      year: 'numeric',
      month: '2-digit',
    }).format(d);
  return month(a) === month(b);
}

export default async function CustomersPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ tenantSlug }, raw] = await Promise.all([params, searchParams]);
  const { filter, q, cursor } = parseListQuery(raw, FILTERS);
  const path = `/t/${tenantSlug}/customers`;
  const source = customersSource();
  const now = new Date();
  const chipFilters: CustomerFilter[] = ['ALL', ...FILTERS];
  const [page, newest, counts, totals] = await Promise.all([
    source.list({ limit: PAGE_SIZE, cursor, filter, q }),
    // Newest first: enough to count this month's sign-ups.
    source.list({ limit: 200, cursor: null, filter: 'ALL', q: '' }),
    source.counts(q),
    // The header counts the whole customer base, whatever the search.
    q ? source.counts('') : null,
  ]);
  const newThisMonth = newest.data.filter((c) => sameLondonMonth(new Date(c.joinedAt), now)).length;

  return (
    <>
      <PageHeader
        title={t('console.nav.customers')}
        description={t('console.cust.description', {
          count: (totals ?? counts).ALL.toLocaleString('en-GB'),
          newCount: newThisMonth.toLocaleString('en-GB'),
        })}
      />
      <ListToolbar
        path={path}
        filter={filter}
        q={q}
        chipsLabel={t('console.cust.filter.label')}
        searchLabel={t('console.cust.search')}
        chips={chipFilters.map((f) => ({
          value: f,
          label: t(CHIP[f] ?? 'console.cust.filter.ALL'),
          count: counts[f as keyof typeof counts] ?? 0,
        }))}
      />
      <Card className="p-0">
        {page.data.length === 0 ? (
          <EmptyState
            title={q ? t('console.list.noMatch', { query: q }) : t('console.cust.empty')}
            action={
              q || filter !== 'ALL' ? (
                <Button asChild variant="outline">
                  <NextLink href={path}>{t('console.list.showAll')}</NextLink>
                </Button>
              ) : undefined
            }
          />
        ) : (
          <CustomersTable customers={page.data} now={now} hrefFor={(id) => `${path}/${id}`} />
        )}
      </Card>
      {cursor || page.nextCursor ? (
        <nav aria-label={t('console.list.pages')} className="mt-3 flex justify-between gap-2">
          {cursor ? (
            <Button asChild variant="outline">
              <NextLink href={listHref(path, { filter, q })}>{t('console.list.first')}</NextLink>
            </Button>
          ) : (
            <span />
          )}
          {page.nextCursor ? (
            <Button asChild variant="outline">
              <NextLink href={listHref(path, { filter, q, cursor: page.nextCursor })}>
                {t('console.list.next')}
              </NextLink>
            </Button>
          ) : null}
        </nav>
      ) : null}
    </>
  );
}
