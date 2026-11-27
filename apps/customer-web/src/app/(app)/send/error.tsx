'use client';
// story: C7-07 · screen: W02 error state (23 §1: error with retry)
import { t } from '@nexus/i18n';
import { Card, ErrorState } from '@nexus/ui';

export default function SendError({ reset }: { error: Error; reset: () => void }) {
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
