'use client';
// story: T2-01 · screen: T03 error state (23 §1: error with retry)
import { t } from '@nexus/i18n';
import { Card, ErrorState } from '@nexus/ui';

export default function CustomersError({ reset }: { error: Error; reset: () => void }) {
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
