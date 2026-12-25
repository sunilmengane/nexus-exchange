// story: P8-03 · screen: S10 · 23 §4 (/compliance/queues, /compliance/cases/{id}) · rules 11, 12, 14
// The MLRO's case queue: held transfers waiting for a decision, most overdue first. `?case=<id>`
// opens one case beside the queue (an audited read). The API shows cases to the MLRO only, so
// anyone else sees an empty queue. Platform staff only: this is not under a tenant's /t/ routes.
import { t } from '@nexus/i18n';
import { Alert, Button, Card, EmptyState, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { CaseDetail } from '../../../../components/compliance/case-detail';
import { CaseQueue } from '../../../../components/compliance/case-queue';
import { complianceSource, type CaseView } from '../../../../lib/api/compliance-source';
import { runCaseAction } from './actions';

export const metadata: Metadata = { title: t('console.case.title') };
export const dynamic = 'force-dynamic';

const VIEWS: readonly CaseView[] = ['OPEN', 'CLOSED', 'ALL'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default async function CompliancePage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; case?: string }>;
}) {
  const query = await searchParams;
  const view = VIEWS.find((v) => v === query.view) ?? 'OPEN';
  const caseId = query.case && UUID.test(query.case) ? query.case : null;
  const source = complianceSource();
  const [cases, detail] = await Promise.all([
    source.list(view),
    caseId ? source.get(caseId) : Promise.resolve(null),
  ]);
  const now = new Date();
  const hrefFor = (id: string) => `?view=${view}&case=${id}`;
  return (
    <main className="mx-auto max-w-6xl p-6">
      <PageHeader
        title={t('console.case.title')}
        description={t('console.case.subtitle')}
        actions={VIEWS.map((v) => (
          <Button key={v} asChild variant={v === view ? 'default' : 'outline'} size="sm">
            <NextLink href={`?view=${v}`} aria-current={v === view ? 'page' : undefined}>
              {t(`console.case.view.${v}`)}
            </NextLink>
          </Button>
        ))}
      />
      {source.live ? null : (
        <Alert tone="info" className="mb-4">
          {t('console.case.sample')}
        </Alert>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-[3fr_2fr]">
        <Card className="overflow-hidden">
          {cases.length === 0 ? (
            <EmptyState title={t('console.case.empty')} />
          ) : (
            <CaseQueue cases={cases} now={now} hrefFor={hrefFor} selectedId={caseId} />
          )}
        </Card>
        {detail ? <CaseDetail detail={detail} now={now} action={runCaseAction} /> : null}
      </div>
    </main>
  );
}
