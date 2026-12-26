// story: C3-01 · screens M05–M07 (docs/mockups/screens/M05-kyc-doc.png, M06-kyc-capture.png)
// The personal ID check, one step per page (/onboarding/kyc/{personal|address|purpose|document|
// capture|review}; spec 23 names M05 /document and M06 /capture). What was saved comes from the API, so the wizard resumes on any device
// (C3-01 AC1). A customer with nothing to do here goes Home.
import { londonDate } from '@nexus/core';
import { t } from '@nexus/i18n';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { AddressForm } from '../../../../../components/kyc/address-form';
import { IdentityStep, SelfieStep } from '../../../../../components/kyc/identity-check';
import { PersonalForm } from '../../../../../components/kyc/personal-form';
import { PurposeForm } from '../../../../../components/kyc/purpose-form';
import { KycReview } from '../../../../../components/kyc/review';
import { WizardFrame } from '../../../../../components/kyc/wizard-frame';
import { getKyc } from '../../../../../lib/api/kyc-source';
import { canOpenStep, isKycStep, nextKycPath } from '../../../../../lib/kyc/wizard';

export const metadata: Metadata = { title: t('kyc.title') };
export const dynamic = 'force-dynamic';

export default async function KycStepPage({ params }: { params: Promise<{ step: string }> }) {
  const { step } = await params;
  if (!isKycStep(step)) notFound();
  const kyc = await getKyc();
  if (!kyc.required) redirect('/home');
  // A step ahead of the next one (e.g. the review with steps missing) goes to the next step.
  if (!canOpenStep(kyc, step)) redirect(nextKycPath(kyc) ?? '/home');
  switch (step) {
    case 'personal':
      return (
        <WizardFrame
          step={step}
          heading={t('kyc.personal.heading')}
          intro={t('kyc.personal.intro')}
        >
          <PersonalForm saved={kyc.saved.personal} />
        </WizardFrame>
      );
    case 'address':
      return (
        <WizardFrame step={step} heading={t('kyc.address.heading')} intro={t('kyc.address.intro')}>
          <AddressForm
            saved={kyc.saved.address}
            today={londonDate(new Date())}
            years={kyc.addressHistoryYears}
          />
        </WizardFrame>
      );
    case 'purpose':
      return (
        <WizardFrame step={step} heading={t('kyc.purpose.heading')} intro={t('kyc.purpose.intro')}>
          <PurposeForm saved={kyc.saved.purpose} />
        </WizardFrame>
      );
    case 'document':
      return (
        <WizardFrame
          step={step}
          heading={t('kyc.identity.heading')}
          intro={t('kyc.identity.intro')}
        >
          <IdentityStep retry={kyc.status === 'RETRY'} />
        </WizardFrame>
      );
    case 'capture':
      return (
        <WizardFrame step={step} heading={t('kyc.selfie.heading')} intro={t('kyc.selfie.intro')}>
          <SelfieStep awaiting={kyc.awaitingProvider} />
        </WizardFrame>
      );
    case 'review':
      return (
        <WizardFrame step={step} heading={t('kyc.review.heading')} intro={t('kyc.review.intro')}>
          <KycReview kyc={kyc} />
        </WizardFrame>
      );
  }
}
