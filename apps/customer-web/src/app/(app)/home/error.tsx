'use client';
// story: P19-05 · screen: W01 error state (23 §1: error with retry). Details stay in the logs.
import { t } from '@nexus/i18n';
import { Card, ErrorState } from '@nexus/ui';

export default function HomeError({ reset }: { error: Error; reset: () => void }) {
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
