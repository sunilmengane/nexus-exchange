// story: C2-03 · screen: M03 (code check) · BR-SE-02 · Second step of customer sign-in: the code from
// an authenticator app (TOTP); enrolment the first time. SMS codes follow with the SMS provider.
import { t } from '@nexus/i18n';
import type { Metadata } from 'next';
import { safeNext, supabaseConfig } from '@nexus/web-auth';
import { TwoStep } from '@nexus/web-auth/two-step';

export const metadata: Metadata = { title: t('auth.twoStep.title') };

export default async function TwoStepPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const { url, key } = supabaseConfig();
  return (
    <main className="grid min-h-screen place-items-center p-4">
      <TwoStep
        supabaseUrl={url}
        supabaseKey={key}
        next={safeNext(typeof raw.next === 'string' ? raw.next : undefined)}
      />
    </main>
  );
}
