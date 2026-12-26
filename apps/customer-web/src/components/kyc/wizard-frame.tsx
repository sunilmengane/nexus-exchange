// story: C3-01 · screens M05–M07 (docs/mockups/screens/M05-kyc-doc.png) · The wizard's frame: back
// link, title, "n of 6" and the progress bar, as in the mockup.
import { t } from '@nexus/i18n';
import { cn } from '@nexus/ui';
import { ChevronLeft } from 'lucide-react';
import NextLink from 'next/link';
import type { ReactNode } from 'react';
import { KYC_STEPS, type KycStep } from '../../lib/kyc/wizard';

export function WizardFrame({
  step,
  heading,
  intro,
  children,
}: {
  step: KycStep;
  heading: string;
  intro?: string;
  children: ReactNode;
}) {
  const index = KYC_STEPS.indexOf(step);
  const previous = index > 0 ? KYC_STEPS[index - 1] : undefined;
  return (
    <div className="mx-auto w-full max-w-xl">
      <div className="mb-3 flex items-center justify-between gap-3">
        {previous ? (
          <NextLink
            href={`/onboarding/kyc/${previous}`}
            className="bg-card hover:bg-muted inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-sm font-semibold"
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
            {t('kyc.back')}
          </NextLink>
        ) : (
          <span />
        )}
        <p className="font-semibold">{t('kyc.title')}</p>
        <p className="text-muted-foreground text-sm">
          {t('kyc.stepOf', { n: String(index + 1), total: String(KYC_STEPS.length) })}
        </p>
      </div>
      <div
        className="mb-6 flex gap-1.5"
        role="progressbar"
        aria-label={t('kyc.title')}
        aria-valuemin={1}
        aria-valuemax={KYC_STEPS.length}
        aria-valuenow={index + 1}
      >
        {KYC_STEPS.map((s, i) => (
          <span
            key={s}
            className={cn('h-1 flex-1 rounded-full', i <= index ? 'bg-primary' : 'bg-muted')}
          />
        ))}
      </div>
      <h1 className="text-2xl font-extrabold tracking-tight">{heading}</h1>
      {intro ? <p className="text-muted-foreground mt-1 mb-5">{intro}</p> : null}
      {children}
    </div>
  );
}
