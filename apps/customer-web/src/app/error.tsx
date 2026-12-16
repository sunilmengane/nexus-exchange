'use client';
// story: P19-05 · 23 §1: error with retry, for failures no page boundary catches.
import { t } from '@nexus/i18n';
import { Card, ErrorState } from '@nexus/ui';

export default function AppError({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="grid min-h-screen place-items-center p-4">
      <Card>
        <ErrorState
          title={t('state.error.title')}
          body={t('state.error.body')}
          retryLabel={t('common.retry')}
          onRetry={reset}
        />
      </Card>
    </main>
  );
}
