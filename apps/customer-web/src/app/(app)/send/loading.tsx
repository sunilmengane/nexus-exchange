// story: C7-07 · screen: W02 loading state (23 §1)
import { t } from '@nexus/i18n';
import { Card, LoadingRows, Skeleton } from '@nexus/ui';

export default function Loading() {
  return (
    <>
      <Skeleton className="mb-2 h-8 w-56" />
      <Skeleton className="mb-5 h-4 w-40" />
      <div className="grid gap-4 min-[1100px]:grid-cols-[minmax(0,1fr)_380px]">
        <Card>
          <LoadingRows rows={3} label={t('common.loading')} />
        </Card>
        <Skeleton className="h-80 rounded-xl" />
      </div>
    </>
  );
}
