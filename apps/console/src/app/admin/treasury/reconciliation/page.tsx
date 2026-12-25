// story: P13-02 · screen: S11 (docs/mockups/screens/S11-treasury-safeguarding.png, "Reconciliation
// breaks") · Open reconciliation breaks, oldest first, rendered from the API (/v1/platform/recon).
// The safeguarding position and partner balances of S11 come with S10-02 and S10-03.
import { t } from '@nexus/i18n';
import { Button, Card, ForbiddenState, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { ReconBreaksTable } from '../../../../components/admin/recon-breaks-table';
import { reconSource } from '../../../../lib/api/recon-source';
import { postToSuspense } from './actions';

export const metadata: Metadata = { title: t('admin.recon.title') };
export const dynamic = 'force-dynamic';

export default async function ReconciliationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = (await searchParams).cursor;
  const cursor = typeof raw === 'string' && /^BRK-\d{1,18}$/.test(raw) ? raw : null;
  const page = await reconSource().listOpen(cursor);
  return (
    <>
      <PageHeader title={t('admin.recon.title')} description={t('admin.recon.description')} />
      <Card className="overflow-hidden p-0">
        {page ? (
          <ReconBreaksTable breaks={page.data} now={new Date()} action={postToSuspense} />
        ) : (
          <ForbiddenState title={t('admin.recon.forbidden')} />
        )}
      </Card>
      {page?.nextCursor ? (
        <div className="mt-4 flex justify-end">
          <Button asChild variant="outline">
            <NextLink href={`?cursor=${encodeURIComponent(page.nextCursor)}`}>
              {t('admin.recon.more')}
            </NextLink>
          </Button>
        </div>
      ) : null}
    </>
  );
}
