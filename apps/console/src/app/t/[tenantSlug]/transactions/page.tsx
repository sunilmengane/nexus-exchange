// story: T3-01, T3-02 · screen: T02 (docs/mockups/screens/T02-transactions.png)
// Every transfer of the tenant: chips by staff group with counts, search (reference, customer,
// recipient, amount), cursor pagination. `?transfer=<id>` opens that transfer in a panel over the
// list (T3-02). Saved views and staff CSV export come with their own stories.
import { formatWhen, t, type MessageKey } from '@nexus/i18n';
import { Button, Card, EmptyState, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import NextLink from 'next/link';
import { ListToolbar } from '../../../../components/list-toolbar';
import {
  PAY_IN,
  TransactionsTable,
  staffStatusText,
} from '../../../../components/transactions/transactions-table';
import { PanelRefresh } from '../../../../components/transactions/panel-refresh';
import { BACKGROUND_COOKIE } from '../../../../components/transactions/panel-refresh-cookie';
import { TransferDetail } from '../../../../components/transactions/transfer-detail';
import { TransferDrawer } from '../../../../components/transactions/transfer-drawer';
import type { TransferFilter } from '../../../../lib/api/tenant-api';
import type { TransferGroup } from '../../../../lib/api/schemas';
import { transfersSource } from '../../../../lib/api/transfers-source';
import {
  escalateTransfer,
  payoutTransferAction,
  refundTransfer,
  releaseTransfer,
  verifyReleaseCode,
} from './actions';
import { listHref, parseId, parseListQuery } from '../../../../lib/list-params';

export const metadata: Metadata = { title: t('console.nav.transactions') };
export const dynamic = 'force-dynamic';

const PAGE_SIZE = 25;
/** Staff groups that cannot change any more: the open panel stops re-reading itself. */
const FINISHED = new Set<TransferGroup>(['DELIVERED', 'REFUNDED', 'CLOSED']);
const FILTERS = ['IN_PROGRESS', 'ON_HOLD', 'NEEDS_ACTION', 'DELIVERED', 'REFUNDED'] as const;
const CHIP: Record<TransferFilter, MessageKey> = {
  ALL: 'console.tx.filter.ALL',
  IN_PROGRESS: 'console.tx.filter.IN_PROGRESS',
  ON_HOLD: 'console.tx.filter.ON_HOLD',
  NEEDS_ACTION: 'console.tx.filter.NEEDS_ACTION',
  DELIVERED: 'console.tx.filter.DELIVERED',
  REFUNDED: 'console.tx.filter.REFUNDED',
  CLOSED: 'console.tx.filter.CLOSED',
};

export default async function TransactionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ tenantSlug }, raw] = await Promise.all([params, searchParams]);
  const { filter, q, cursor } = parseListQuery(raw, FILTERS);
  const openId = parseId(raw.transfer);
  const path = `/t/${tenantSlug}/transactions`;
  const now = new Date();
  const source = transfersSource();
  // Set by the open panel's refresh just before each re-read (OQ-81); only meaningful for that transfer.
  const background = openId !== null && (await cookies()).get(BACKGROUND_COOKIE)?.value === openId;
  const chipFilters: TransferFilter[] = ['ALL', ...FILTERS];
  const [detail, page, tally] = await Promise.all([
    openId ? source.get(openId, { background }) : Promise.resolve(null),
    source.list({ limit: PAGE_SIZE, cursor, filter, q, background }),
    // One call for all chips; only the list above is an audited search.
    source.counts(q),
  ]);
  const total = tally.counts.ALL;

  return (
    <>
      <PageHeader
        title={t('console.nav.transactions')}
        description={t('console.tx.description', {
          count: `${total.toLocaleString('en-GB')}${total >= tally.cap ? '+' : ''}`,
        })}
      />
      <ListToolbar
        path={path}
        filter={filter}
        q={q}
        chipsLabel={t('console.tx.filter.label')}
        searchLabel={t('console.tx.search')}
        chips={chipFilters.map((f) => ({
          value: f,
          label: t(CHIP[f]),
          count: tally.counts[f],
          capped: tally.counts[f] >= tally.cap,
        }))}
      />
      <Card className="p-0">
        {page.data.length === 0 ? (
          <EmptyState
            title={q ? t('console.list.noMatch', { query: q }) : t('console.tx.empty')}
            action={
              q || filter !== 'ALL' ? (
                <Button asChild variant="outline">
                  <NextLink href={path}>{t('console.list.showAll')}</NextLink>
                </Button>
              ) : undefined
            }
          />
        ) : (
          <TransactionsTable
            transfers={page.data}
            now={now}
            selectedId={openId}
            hrefFor={(id) => listHref(path, { filter, q, cursor }, { key: 'transfer', id })}
          />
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
      {openId ? (
        <TransferDrawer
          key={openId}
          transferId={openId}
          closeHref={listHref(path, { filter, q, cursor })}
          title={detail ? detail.ref : t('console.txd.notFound')}
          subtitle={
            detail
              ? `${formatWhen(detail.createdAt, now)} · ${t(PAY_IN[detail.payInMethod])}`
              : undefined
          }
          status={
            detail
              ? { label: staffStatusText(detail.staffStatus.label), tone: detail.staffStatus.tone }
              : undefined
          }
        >
          {detail ? (
            <PanelRefresh active={!FINISHED.has(detail.staffStatus.group)} transferId={detail.id} />
          ) : null}
          {detail ? (
            <TransferDetail
              detail={detail}
              now={now}
              release={releaseTransfer}
              escalate={escalateTransfer}
              refund={refundTransfer}
              payoutAction={payoutTransferAction}
              verifyCode={verifyReleaseCode}
              customerHref={`/t/${tenantSlug}/customers/${detail.customer.id}`}
            />
          ) : null}
        </TransferDrawer>
      ) : null}
    </>
  );
}
