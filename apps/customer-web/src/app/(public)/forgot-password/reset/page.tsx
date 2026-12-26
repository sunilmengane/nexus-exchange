// story: C2-05 · screen: /forgot-password/reset (23 route map; no mockup) · The emailed link lands
// here with its token in the URL fragment; the form reads it in the browser.
import { t } from '@nexus/i18n';
import { Card } from '@nexus/ui';
import type { Metadata } from 'next';
import { ResetPasswordForm } from '../../../../components/password-reset/reset-password-form';

export const metadata: Metadata = { title: t('forgot.reset.title') };

export default function ResetPasswordPage() {
  return (
    <main className="grid min-h-screen place-items-center p-4">
      <Card className="w-full max-w-sm p-6">
        <p className="text-primary mb-4 text-sm font-semibold">{t('common.brand')}</p>
        <h1 className="mb-4 text-xl font-bold">{t('forgot.reset.title')}</h1>
        <ResetPasswordForm />
      </Card>
    </main>
  );
}
