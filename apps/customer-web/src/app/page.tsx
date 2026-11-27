// story: P19-01-T1 · screen: placeholder (replaced by the first real screen story)
import { t } from '@nexus/i18n';
import { Card, CardDescription, CardTitle } from '@nexus/ui';

export default function Page() {
  return (
    <main className="mx-auto my-8 max-w-lg px-4">
      <Card className="border-t-primary border-t-4 p-8">
        <CardTitle className="mb-2 text-2xl">{t('placeholder.title')}</CardTitle>
        <p className="mb-4">{t('placeholder.customerWeb.subtitle')}</p>
        <CardDescription>{t('placeholder.note')}</CardDescription>
      </Card>
    </main>
  );
}
