// story: C11-01, C11-06 · screen: W04 (docs/mockups/screens/W04-activity.png)
// Every transfer the customer made: search (name, reference, amount), filter chips with counts,
// cursor pagination and a CSV export. Server-rendered: search is a GET form and chips/pages are
// links, so it works without JavaScript and every view has its own URL.
import { t, type MessageKey } from '@nexus/i18n';
import { Button, Card, EmptyState, PageHeader } from '@nexus/ui';
import { Download, Search } from 'lucide-react';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { TransferTable } from '../../../components/transfers/transfer-table';
import { getCustomerApi } from '../../../lib/api/customer-api';
import type { TransferFilter } from '../../../lib/api/customer-api-contract';
import { activityHref, parseActivityParams, TRANSFER_FILTERS } from '../../../lib/transfers/params';

export const metadata: Metadata = { title: t('customer.nav.activity') };
export const dynamic = 'force-dynamic';

const PAGE_SIZE = 20;

const CHIP_LABEL: Record<TransferFilter, MessageKey> = {
  ALL: 'activity.filter.ALL',
  NEEDS_YOU: 'activity.filter.NEEDS_YOU',
  IN_PROGRESS: 'activity.filter.IN_PROGRESS',
  DONE: 'activity.filter.DONE',
};

export default async function ActivityPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { filter, q, cursor } = parseActivityParams(await searchParams);
  const api = getCustomerApi();
  const now = new Date();
  const [page, ...counts] = await Promise.all([
    api.listTransfers({ limit: PAGE_SIZE, cursor, filter, q }),
    // Chip counts for the current search. The mock counts by listing; the real API should return
    // counts with the list (P19-02) rather than four calls.
    ...TRANSFER_FILTERS.map((f) =>
      api.listTransfers({ limit: 200, filter: f, q }).then((p) => p.data.length),
    ),
  ]);
  const exportHref = `/api/transfers/export${activityHref({ filter, q }).replace('/transfers', '')}`;

  return (
    <>
      <PageHeader
        title={t('customer.nav.activity')}
        description={t('activity.description')}
        actions={
          <Button asChild variant="outline">
            <a href={exportHref} download>
              <Download aria-hidden="true" />
              {t('activity.export')}
            </a>
          </Button>
        }
      />

      <div className="mb-3.5 flex flex-wrap items-center gap-2.5">
        <form action="/transfers" method="get" role="search" className="min-w-64 flex-1 max-w-lg">
          {filter !== 'ALL' ? <input type="hidden" name="filter" value={filter} /> : null}
          <label htmlFor="activity-q" className="sr-only">
            {t('activity.search.label')}
          </label>
          <div className="bg-card text-muted-foreground flex h-10 items-center gap-2 rounded-[10px] border px-3 focus-within:outline-3 focus-within:outline-ring">
            <Search className="size-4 shrink-0" aria-hidden="true" />
            <input
              id="activity-q"
              type="search"
              name="q"
              defaultValue={q}
              maxLength={60}
              placeholder={t('activity.search.label')}
              className="text-foreground h-full w-full bg-transparent text-sm outline-none"
            />
            <button type="submit" className="text-primary text-sm font-semibold">
              {t('activity.search.submit')}
            </button>
          </div>
        </form>

        <nav aria-label={t('activity.filter.label')}>
          <ul className="flex flex-wrap gap-1.5">
            {TRANSFER_FILTERS.map((f, i) => {
              const active = f === filter;
              return (
                <li key={f}>
                  <NextLink
                    href={activityHref({ filter: f, q })}
                    aria-current={active ? 'page' : undefined}
                    className={
                      active
                        ? 'bg-foreground text-background inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold'
                        : 'bg-card inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold'
                    }
                  >
                    {t(CHIP_LABEL[f])}
                    <span className={active ? 'opacity-75' : 'text-muted-foreground'}>
                      {counts[i]}
                    </span>
                  </NextLink>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>

      <Card className="p-0">
        {page.data.length === 0 ? (
          <EmptyState
            title={q ? t('activity.empty.search', { query: q }) : t('activity.empty.filter')}
            action={
              q || filter !== 'ALL' ? (
                <Button asChild variant="outline">
                  <NextLink href="/transfers">{t('activity.empty.showAll')}</NextLink>
                </Button>
              ) : undefined
            }
          />
        ) : (
          <TransferTable transfers={page.data} now={now} caption={t('customer.nav.activity')} />
        )}
      </Card>

      {cursor || page.nextCursor ? (
        <nav aria-label={t('activity.pages.label')} className="mt-3 flex justify-between gap-2">
          {cursor ? (
            <Button asChild variant="outline">
              <NextLink href={activityHref({ filter, q })}>{t('activity.pages.first')}</NextLink>
            </Button>
          ) : (
            <span />
          )}
          {page.nextCursor ? (
            <Button asChild variant="outline">
              <NextLink href={activityHref({ filter, q, cursor: page.nextCursor })}>
                {t('activity.pages.next')}
              </NextLink>
            </Button>
          ) : null}
        </nav>
      ) : null}
    </>
  );
}
