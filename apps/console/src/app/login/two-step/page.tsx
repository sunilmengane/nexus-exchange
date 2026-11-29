// story: P1-05 · rule 11 · Staff two-step sign-in (AAL2): enrol an authenticator app the first time,
// then enter its code. The form is a client component because Supabase returns the enrolment QR
// code only once, at enrolment.
import { t } from '@nexus/i18n';
import type { Metadata } from 'next';
import { safeNext, supabaseConfig } from '../../../lib/supabase/config';
import { TwoStep } from './two-step';

export const metadata: Metadata = { title: t('console.twoStep.title') };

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
