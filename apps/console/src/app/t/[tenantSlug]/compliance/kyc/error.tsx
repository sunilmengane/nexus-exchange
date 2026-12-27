'use client';
// story: T4-01 · screen: /t/{slug}/compliance/kyc error state (23 §1: error with retry)
import { t } from '@nexus/i18n';
import { Card, ErrorState } from '@nexus/ui';

export default function KycReviewError({ reset }: { error: Error; reset: () => void }) {
  return (
    <Card>
      <ErrorState
        title={t('state.error.title')}
        body={t('state.error.body')}
        retryLabel={t('common.retry')}
        onRetry={reset}
      />
    </Card>
  );
}
