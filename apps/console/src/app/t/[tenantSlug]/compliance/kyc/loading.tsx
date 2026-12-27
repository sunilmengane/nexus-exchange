// story: T4-01 · screen: /t/{slug}/compliance/kyc loading state (23 §1)
import { t } from '@nexus/i18n';
import { Card, LoadingRows, Skeleton } from '@nexus/ui';

export default function Loading() {
  return (
    <>
      <Skeleton className="mb-2 h-8 w-52" />
      <Skeleton className="mb-5 h-4 w-40" />
      <Card>
        <LoadingRows rows={7} label={t('common.loading')} />
      </Card>
    </>
  );
}
