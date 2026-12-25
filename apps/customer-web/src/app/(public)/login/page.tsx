// story: C2-03 · screen: M04 (web: "Use password instead") · BR-SE-02 · Customer sign-in: email and
// password, then the authenticator code on /login/two-step. Built from the design system and the M04
// header (brand mark + name); web has no biometric unlock.
import { t } from '@nexus/i18n';
import { Alert, Button, Card, Input, Label } from '@nexus/ui';
import type { Metadata } from 'next';
import NextLink from 'next/link';
import { safeNext } from '@nexus/web-auth';
import { signIn } from './actions';

export const metadata: Metadata = { title: t('customer.login.title') };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const next = safeNext(typeof raw.next === 'string' ? raw.next : undefined);
  const failed = raw.error === '1';
  const reset = raw.reset === '1';
  return (
    <main className="grid min-h-screen place-items-center p-4">
      <Card className="w-full max-w-sm p-6">
        <p className="text-primary mb-4 text-sm font-semibold">{t('common.brand')}</p>
        <h1 className="text-xl font-bold">{t('customer.login.title')}</h1>
        <p className="text-muted-foreground mt-1 mb-5 text-sm">{t('customer.login.subtitle')}</p>
        {reset ? (
          <Alert tone="success" className="mb-4" role="status">
            {t('customer.login.reset')}
          </Alert>
        ) : null}
        {failed ? (
          <Alert tone="danger" className="mb-4" role="alert">
            {t('customer.login.failed')}
          </Alert>
        ) : null}
        <form action={signIn} className="grid gap-4">
          <input type="hidden" name="next" value={next} />
          <div className="grid gap-1.5">
            <Label htmlFor="email">{t('customer.login.email')}</Label>
            <Input id="email" name="email" type="email" autoComplete="username" required />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="password">{t('customer.login.password')}</Label>
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
          </div>
          <Button type="submit">{t('customer.login.submit')}</Button>
        </form>
        <p className="mt-4 text-sm">
          <NextLink
            href="/forgot-password"
            className="text-primary underline-offset-4 hover:underline"
          >
            {t('customer.login.forgot')}
          </NextLink>
        </p>
      </Card>
    </main>
  );
}
