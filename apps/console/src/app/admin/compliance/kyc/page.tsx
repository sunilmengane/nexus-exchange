// story: T4-01 · screen: /admin/compliance/kyc (23 §3) · 04b T4-01 · 00 CF-08 · OQ-204 · rules 11, 12,
// 14 · The Client's MLRO side of the KYC review queue: every tenant's ID checks waiting for a person,
// oldest first; `?level=MLRO` keeps the ones that are the MLRO's to decide (escalated, overdue at the
// first line, or from a tenant without a first line). `?applicant=<id>` opens one (an audited read).
// The MLRO may give any tier. Platform staff only: this is not under a tenant's /t/ routes.
import { t } from '@nexus/i18n';
import { Alert, Button, Card, EmptyState, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { KycQueue, KycReviewDetail } from '../../../../components/compliance/kyc-review';
import {
  KYC_INFO_TEMPLATES,
  KYC_REJECT_REASONS,
  KYC_TIERS,
  kycReviewSource,
} from '../../../../lib/api/kyc-review-source';
import { decideKyc, openKycDocument } from './actions';

export const metadata: Metadata = { title: t('console.kyc.title') };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LEVELS = ['MLRO', 'ALL'] as const;

export default async function PlatformKycReviewPage({
  searchParams,
}: {
  searchParams: Promise<{ level?: string; applicant?: string }>;
}) {
  const query = await searchParams;
  const level = LEVELS.find((l) => l === query.level) ?? 'MLRO';
  const applicantId = query.applicant && UUID.test(query.applicant) ? query.applicant : null;
  const source = kycReviewSource('platform');
  const [all, detail] = await Promise.all([
    source.list(),
    applicantId ? source.get(applicantId) : Promise.resolve(null),
  ]);
  const items = level === 'MLRO' ? all.filter((i) => i.level === 'MLRO') : all;
  const now = new Date();
  return (
    <main className="mx-auto max-w-6xl p-6">
      <PageHeader
        title={t('console.kyc.title')}
        description={t('console.kyc.subtitleMlro')}
        actions={LEVELS.map((l) => (
          <Button key={l} asChild variant={l === level ? 'default' : 'outline'} size="sm">
            <NextLink href={`?level=${l}`} aria-current={l === level ? 'page' : undefined}>
              {t(`console.kyc.view.${l}`)}
            </NextLink>
          </Button>
        ))}
      />
      {source.live ? null : (
        <Alert tone="info" className="mb-4">
          {t('console.kyc.sample')}
        </Alert>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-[3fr_2fr]">
        <Card className="overflow-hidden">
          {items.length === 0 ? (
            <EmptyState title={t('console.kyc.empty')} />
          ) : (
            <KycQueue
              items={items}
              now={now}
              hrefFor={(id) => `?level=${level}&applicant=${id}`}
              selectedId={applicantId}
            />
          )}
        </Card>
        {detail ? (
          <KycReviewDetail
            detail={detail}
            now={now}
            tiers={KYC_TIERS}
            reasons={KYC_REJECT_REASONS}
            templates={KYC_INFO_TEMPLATES}
            decide={decideKyc}
            openDocument={openKycDocument.bind(null, detail.id)}
          />
        ) : null}
      </div>
    </main>
  );
}
