// story: P1-05 · screen: console sign-in. No mockup exists for it (23, tenant-console mockup), so it
// is built from the design system; see the PR. Email + password; two-step follows on /login/two-step.
import { t } from '@nexus/i18n';
import { Alert, Button, Card, Input, Label } from '@nexus/ui';
import type { Metadata } from 'next';
import { safeNext } from '../../lib/supabase/config';
import { signIn } from './actions';

export const metadata: Metadata = { title: t('console.login.title') };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const next = safeNext(typeof raw.next === 'string' ? raw.next : undefined);
  const failed = raw.error === '1';
  return (
    <main className="grid min-h-screen place-items-center p-4">
      <Card className="w-full max-w-sm p-6">
        <h1 className="text-xl font-bold">{t('console.login.title')}</h1>
        <p className="text-muted-foreground mt-1 mb-5 text-sm">{t('console.login.subtitle')}</p>
        {failed ? (
          <Alert tone="danger" className="mb-4" role="alert">
            {t('console.login.failed')}
          </Alert>
        ) : null}
        <form action={signIn} className="grid gap-4">
          <input type="hidden" name="next" value={next} />
          <div className="grid gap-1.5">
            <Label htmlFor="email">{t('console.login.email')}</Label>
            <Input id="email" name="email" type="email" autoComplete="username" required />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="password">{t('console.login.password')}</Label>
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              minLength={12}
            />
          </div>
          <Button type="submit">{t('console.login.submit')}</Button>
        </form>
      </Card>
    </main>
  );
}
