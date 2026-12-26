// story: C2-05 · screen: /forgot-password (23 route map; no mockup, built from the design system and
// the M04 header) · Ask for a reset link by email.
import { t } from '@nexus/i18n';
import { Alert, Button, Card, Input, Label } from '@nexus/ui';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { requestReset } from './actions';

export const metadata: Metadata = { title: t('forgot.title') };

export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sent = (await searchParams).sent === '1';
  return (
    <main className="grid min-h-screen place-items-center p-4">
      <Card className="w-full max-w-sm p-6">
        <p className="text-primary mb-4 text-sm font-semibold">{t('common.brand')}</p>
        <h1 className="text-xl font-bold">{t('forgot.title')}</h1>
        {sent ? (
          <Alert tone="info" className="mt-4" role="status">
            {t('forgot.sent')}
          </Alert>
        ) : (
          <>
            <p className="text-muted-foreground mt-1 mb-5 text-sm">{t('forgot.subtitle')}</p>
            <form action={requestReset} className="grid gap-4">
              <div className="grid gap-1.5">
                <Label htmlFor="email">{t('forgot.email')}</Label>
                <Input id="email" name="email" type="email" autoComplete="username" required />
              </div>
              <Button type="submit">{t('forgot.submit')}</Button>
            </form>
          </>
        )}
        <p className="mt-4 text-sm">
          <NextLink href="/login" className="text-primary underline-offset-4 hover:underline">
            {t('forgot.back')}
          </NextLink>
        </p>
      </Card>
    </main>
  );
}
