// story: P19-01-T1 · screen: placeholder (replaced by the first real screen story)
import { t } from '@nexus/i18n';

export default function Page() {
  return (
    <main className="nx-placeholder">
      <h1>{t('placeholder.title')}</h1>
      <p>{t('placeholder.customerWeb.subtitle')}</p>
      <p className="nx-placeholder__note">{t('placeholder.note')}</p>
    </main>
  );
}
