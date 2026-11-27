// story: C11-01 · screen: W04 loading state (23 §1)
import { t } from '@nexus/i18n';
import { Card, LoadingRows, Skeleton } from '@nexus/ui';

export default function Loading() {
  return (
    <>
      <Skeleton className="mb-2 h-8 w-40" />
      <Skeleton className="mb-5 h-4 w-52" />
      <Card>
        <LoadingRows rows={6} label={t('common.loading')} />
      </Card>
    </>
  );
}
