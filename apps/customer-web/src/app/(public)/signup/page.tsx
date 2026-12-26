// story: C2-01, C2-02 · screen: M02 (docs/mockups/screens/M02-signup.png) · 04a C2-01 · Create an
// account on the customer website. What may be chosen (countries) and accepted (the Terms and Privacy
// notice in force) comes from the API for this site's tenant.
import { t } from '@nexus/i18n';
import { Alert, Card } from '@nexus/ui';
import type { Metadata } from 'next';
import { SignupForm } from '../../../components/signup/signup-form';
import { signupOptions } from '../../../lib/signup/api';
import { startSignup } from './actions';

export const metadata: Metadata = { title: t('auth.signup.title') };

export default async function SignupPage() {
  const options = await signupOptions();
  return (
    <main className="grid min-h-screen place-items-center p-4">
      {options ? (
        <SignupForm
          action={startSignup}
          sendingCountries={options.sendingCountries}
          passwordMinLength={options.passwordMinLength}
          legal={{
            termsId: options.terms.id,
            privacyId: options.privacy.id,
            termsBody: options.terms.bodyMd,
            privacyBody: options.privacy.bodyMd,
          }}
        />
      ) : (
        <Card className="w-full max-w-md p-6">
          <h1 className="mb-4 text-2xl font-bold">{t('auth.signup.title')}</h1>
          <Alert tone="danger" role="alert">
            {t('auth.signup.error.unavailable')}
          </Alert>
        </Card>
      )}
    </main>
  );
}
