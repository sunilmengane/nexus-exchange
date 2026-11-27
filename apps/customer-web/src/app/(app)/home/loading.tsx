// story: P19-05 · screen: W01 loading state (23 §1: skeleton)
import { t } from '@nexus/i18n';
import { Card, LoadingRows, Skeleton } from '@nexus/ui';

export default function Loading() {
  return (
    <>
      <Skeleton className="mb-2 h-8 w-72" />
      <Skeleton className="mb-5 h-4 w-44" />
      <div className="grid gap-3.5 min-[1100px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Skeleton className="h-64 rounded-xl" />
        <Skeleton className="h-64 rounded-xl" />
      </div>
      <Card className="mt-3.5">
        <LoadingRows label={t('common.loading')} />
      </Card>
    </>
  );
}
