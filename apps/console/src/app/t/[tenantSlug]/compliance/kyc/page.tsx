// story: T4-01 · screen: /t/{slug}/compliance/kyc (23 §3) · 04b T4-01 · 00 CF-08 · rules 11, 12, 14
// The tenant's first-line KYC review queue: its own customers whose ID check waits for a person,
// oldest first, with when each must be decided by. `?applicant=<id>` opens one beside the queue (an
// audited read). An item the first line hands on (or does not decide in time) goes to the Client's
// MLRO and leaves this queue. The decisions are 🔐 and come from the API's `actions` array.
import { t } from '@nexus/i18n';
import { Alert, Card, EmptyState, PageHeader } from '@nexus/ui';
import type { Metadata } from 'next';
import { KycQueue, KycReviewDetail } from '../../../../../components/compliance/kyc-review';
import {
  KYC_INFO_TEMPLATES,
  KYC_REJECT_REASONS,
  kycReviewSource,
} from '../../../../../lib/api/kyc-review-source';
import { decideKyc, openKycDocument, verifyKycCode } from './actions';

export const metadata: Metadata = { title: t('console.kyc.title') };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// 06 §6.1: tier 3 is the MLRO's only.
const FIRST_LINE_TIERS = ['T1', 'T2'] as const;

export default async function TenantKycReviewPage({
  searchParams,
}: {
  searchParams: Promise<{ applicant?: string }>;
}) {
  const query = await searchParams;
  const applicantId = query.applicant && UUID.test(query.applicant) ? query.applicant : null;
  const source = kycReviewSource('tenant');
  const [items, detail] = await Promise.all([
    source.list(),
    applicantId ? source.get(applicantId) : Promise.resolve(null),
  ]);
  const now = new Date();
  return (
    <>
      <PageHeader title={t('console.kyc.title')} description={t('console.kyc.subtitle')} />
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
              hrefFor={(id) => `?applicant=${id}`}
              selectedId={applicantId}
            />
          )}
        </Card>
        {detail ? (
          <KycReviewDetail
            detail={detail}
            now={now}
            tiers={FIRST_LINE_TIERS}
            reasons={KYC_REJECT_REASONS}
            templates={KYC_INFO_TEMPLATES}
            decide={decideKyc}
            verifyCode={verifyKycCode}
            openDocument={openKycDocument.bind(null, detail.id)}
          />
        ) : null}
      </div>
    </>
  );
}
