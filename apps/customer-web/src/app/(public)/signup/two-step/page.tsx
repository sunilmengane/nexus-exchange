// story: C2-01 · screen: M03 (two-step set-up) · BR-SE-02 · OQ-106 · The last sign-up step: confirm
// the password once, then set up an authenticator app (the same two-step sign-in /login asks for). Then
// on to the ID check. SMS as a second factor comes later (OQ-106).
import { t } from '@nexus/i18n';
import { Alert, Button, Card, Input, Label } from '@nexus/ui';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { supabaseConfig } from '@nexus/web-auth';
import { createSupabaseServer } from '@nexus/web-auth/server';
import { TwoStep } from '@nexus/web-auth/two-step';
import { maskEmail, readProgress } from '../../../../lib/signup/progress';
import { finishSignupLogin } from './actions';

export const metadata: Metadata = { title: t('auth.signup.finish.title') };

/** Where a new customer goes once two-step sign-in is set up (C2-01 -> C3-01). */
const AFTER_SIGNUP = '/onboarding/kyc/personal';

export default async function SignupTwoStepPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const supabase = await createSupabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) {
    const { url, key } = supabaseConfig();
    return (
      <main className="grid min-h-screen place-items-center p-4">
        <TwoStep supabaseUrl={url} supabaseKey={key} next={AFTER_SIGNUP} />
      </main>
    );
  }
  const progress = await readProgress();
  if (!progress) redirect('/login');
  const failed = (await searchParams).error === '1';
  return (
    <main className="grid min-h-screen place-items-center p-4">
      <Card className="w-full max-w-sm p-6">
        <p className="text-primary mb-4 text-sm font-semibold">{t('common.brand')}</p>
        <h1 className="text-xl font-bold">{t('auth.signup.finish.title')}</h1>
        <p className="text-muted-foreground mt-1 mb-5 text-sm">{t('auth.signup.finish.body')}</p>
        {failed ? (
          <Alert tone="danger" className="mb-4" role="alert">
            {t('auth.signup.finish.failed')}
          </Alert>
        ) : null}
        <form action={finishSignupLogin} className="grid gap-4">
          <p className="text-sm">{maskEmail(progress.email)}</p>
          <div className="grid gap-1.5">
            <Label htmlFor="finish-password">{t('auth.signup.finish.password')}</Label>
            <Input
              id="finish-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
          </div>
          <Button type="submit">{t('auth.signup.finish.submit')}</Button>
        </form>
      </Card>
    </main>
  );
}
