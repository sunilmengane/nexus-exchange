// story: C2-01 AC2 · screen: M03 (docs/mockups/screens/M03-otp.png) · BR-SE-02 · The sign-up codes:
// the email one first, then the SMS one. Without a sign-up under way this page sends them to /signup.
import { t } from '@nexus/i18n';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { VerifyForm } from '../../../../components/signup/verify-form';
import { maskEmail, readProgress } from '../../../../lib/signup/progress';
import { resendCode, verifyCode } from './actions';

export const metadata: Metadata = { title: t('auth.signup.verify.title') };

export default async function VerifyPage() {
  const progress = await readProgress();
  if (!progress) redirect('/signup');
  if (progress.verified.EMAIL && progress.verified.SMS) redirect('/signup/two-step');
  const channel = progress.verified.EMAIL ? 'SMS' : 'EMAIL';
  return (
    <main className="grid min-h-screen place-items-center p-4">
      <VerifyForm
        key={channel}
        channel={channel}
        destination={channel === 'EMAIL' ? maskEmail(progress.email) : `•••${progress.phoneEnd}`}
        sentAt={progress.sentAt[channel]}
        resendSeconds={progress.resendSeconds}
        verify={verifyCode}
        resend={resendCode}
      />
    </main>
  );
}
