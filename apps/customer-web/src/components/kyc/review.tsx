'use client';
// story: C3-01 · step 6 of 6 · Every answer, with an edit link per section, then submit
// (POST /api/kyc/submit); the waiting page follows. C3-04: the open tasks are linked (OQ-226).
import { formatShortDate, t } from '@nexus/i18n';
import { Alert, Button } from '@nexus/ui';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { optionLabel, type Kyc, type KycAddress } from '../../lib/kyc/wizard';
import { KycTasksBanner } from './tasks-banner';

const oneLine = (a: KycAddress) =>
  [a.line1, a.line2, a.city, a.postcode, t(optionLabel('country', a.country))]
    .filter(Boolean)
    .join(', ');

function Section({ title, step, children }: { title: string; step: string; children: ReactNode }) {
  return (
    <section className="bg-card rounded-2xl border p-4">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-semibold">{title}</h2>
        <NextLink
          href={`/onboarding/kyc/${step}`}
          className="text-primary text-sm font-semibold"
          aria-label={t('kyc.review.editLabel', { section: title })}
        >
          {t('kyc.review.edit')}
        </NextLink>
      </div>
      <dl className="space-y-1 text-sm">{children}</dl>
    </section>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium">{value}</dd>
    </div>
  );
}

export function KycReview({ kyc }: { kyc: Kyc }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { personal, address, purpose } = kyc.saved;
  const identity = kyc.steps.find((s) => s.key === 'identity')?.done ?? false;
  // C3-04: a document asked for is sent on /profile/documents; sending it submits again by itself.
  const uploadsOpen = kyc.tasks.some((task) => task.kind === 'UPLOAD');

  async function submit() {
    setBusy(true);
    setFailed(false);
    const res = await fetch('/api/kyc/submit', { method: 'POST' }).catch(() => null);
    setBusy(false);
    if (res?.ok) router.push('/onboarding/kyc/verifying');
    else setFailed(true);
  }

  return (
    <div className="space-y-4">
      <KycTasksBanner tasks={kyc.tasks} />
      <Section title={t('kyc.review.personal')} step="personal">
        {personal ? (
          <>
            <Row
              label={t('kyc.personal.firstName')}
              value={[personal.firstName, personal.middleName].filter(Boolean).join(' ')}
            />
            <Row label={t('kyc.personal.lastName')} value={personal.lastName} />
            <Row label={t('kyc.personal.dob')} value={formatShortDate(personal.dob)} />
            <Row
              label={t('kyc.personal.nationality')}
              value={personal.nationality.map((c) => t(optionLabel('country', c))).join(', ')}
            />
            <Row
              label={t('kyc.personal.occupation')}
              value={t(optionLabel('occupation', personal.occupation))}
            />
            <Row
              label={t('kyc.personal.employmentStatus')}
              value={t(optionLabel('employment', personal.employmentStatus))}
            />
          </>
        ) : null}
      </Section>
      <Section title={t('kyc.review.address')} step="address">
        {address ? (
          <>
            <Row label={t('kyc.review.address')} value={oneLine(address.address)} />
            <Row label={t('kyc.address.since')} value={formatShortDate(address.addressSince)} />
            {address.previousAddress ? (
              <Row
                label={t('kyc.review.previousAddress')}
                value={oneLine(address.previousAddress)}
              />
            ) : null}
          </>
        ) : null}
      </Section>
      <Section title={t('kyc.review.purpose')} step="purpose">
        {purpose ? (
          <>
            <Row
              label={t('kyc.purpose.purpose')}
              value={t(optionLabel('purpose', purpose.purpose))}
            />
            <Row
              label={t('kyc.purpose.monthly')}
              value={t(optionLabel('monthly', purpose.expectedMonthlyBand))}
            />
            <Row
              label={t('kyc.purpose.sourceOfFunds')}
              value={t(optionLabel('funds', purpose.sourceOfFunds))}
            />
          </>
        ) : null}
      </Section>
      <Section title={t('kyc.review.identity')} step="document">
        {identity ? (
          <Row label={t('kyc.review.identity')} value={t('kyc.review.identityDone')} />
        ) : null}
      </Section>
      {failed ? <Alert tone="danger">{t('kyc.review.submitFailed')}</Alert> : null}
      {uploadsOpen ? null : (
        <Button
          type="button"
          className="w-full"
          onClick={() => void submit()}
          disabled={busy || !personal || !address || !purpose || !identity}
        >
          {t('kyc.review.submit')}
        </Button>
      )}
    </div>
  );
}
