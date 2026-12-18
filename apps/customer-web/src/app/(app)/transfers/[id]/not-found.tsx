// story: C11-02 · screen: M15 empty state (23 §1) · an unknown id, or someone else's transfer.
import { t } from '@nexus/i18n';
import { Button, Card, EmptyState } from '@nexus/ui';
import NextLink from 'next/link';

export default function TransferNotFound() {
  return (
    <Card>
      <EmptyState
        title={t('track.notFound')}
        action={
          <Button asChild variant="outline">
            <NextLink href="/transfers">{t('track.back')}</NextLink>
          </Button>
        }
      />
    </Card>
  );
}
