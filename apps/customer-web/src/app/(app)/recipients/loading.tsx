// story: C6-01 · screen: W03 loading state (23 §1)
import { t } from '@nexus/i18n';
import { Card, LoadingRows, Skeleton } from '@nexus/ui';

export default function Loading() {
  return (
    <>
      <Skeleton className="mb-2 h-8 w-48" />
      <Skeleton className="mb-5 h-4 w-36" />
      <Card>
        <LoadingRows rows={5} label={t('common.loading')} />
      </Card>
    </>
  );
}
