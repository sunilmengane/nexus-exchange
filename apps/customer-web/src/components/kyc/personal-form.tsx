'use client';
// story: C3-01 · screen M05 (docs/mockups/screens/M05-kyc-doc.png, step 1 of 6) · BR-KYC-08 · Name
// and date of birth as on the ID, nationality, occupation and employment status, each chosen from a
// list. Saved on Continue, so the wizard resumes on any device (C3-01 AC1); the API refuses under 18.
import { t } from '@nexus/i18n';
import { Alert, Button, FieldError, Input, Label, Select } from '@nexus/ui';
import { useRouter } from 'next/navigation';
import { useId, useState, type FormEvent } from 'react';
import { COUNTRIES, EMPLOYMENT, OCCUPATIONS, optionLabel, type Kyc } from '../../lib/kyc/wizard';
import { fieldCode, saveStep } from './save-step';

export function PersonalForm({ saved }: { saved: Kyc['saved']['personal'] }) {
  const router = useRouter();
  const id = useId();
  const [firstName, setFirstName] = useState(saved?.firstName ?? '');
  const [middleName, setMiddleName] = useState(saved?.middleName ?? '');
  const [lastName, setLastName] = useState(saved?.lastName ?? '');
  const [dob, setDob] = useState(saved?.dob ?? '');
  const [nationality, setNationality] = useState(saved?.nationality[0] ?? '');
  const [occupation, setOccupation] = useState(saved?.occupation ?? '');
  const [employment, setEmployment] = useState(saved?.employmentStatus ?? '');
  const [fields, setFields] = useState<{ path: string; code: string }[] | null>(null);
  const [saving, setSaving] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    const result = await saveStep('personal', {
      firstName,
      middleName: middleName.trim() || null,
      lastName,
      dob,
      nationality: [nationality],
      occupation,
      employmentStatus: employment,
    });
    setSaving(false);
    if (result.ok) router.push('/onboarding/kyc/address');
    else setFields(result.fields);
  }

  const under18 = fields ? fieldCode(fields, 'dob') === 'UNDER_18' : false;
  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate={false}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${id}-first`}>{t('kyc.personal.firstName')}</Label>
          <Input
            id={`${id}-first`}
            required
            autoComplete="given-name"
            maxLength={100}
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
          />
        </div>
        <div>
          <Label htmlFor={`${id}-middle`}>{t('kyc.personal.middleName')}</Label>
          <Input
            id={`${id}-middle`}
            autoComplete="additional-name"
            maxLength={100}
            value={middleName}
            onChange={(e) => setMiddleName(e.target.value)}
          />
        </div>
      </div>
      <div>
        <Label htmlFor={`${id}-last`}>{t('kyc.personal.lastName')}</Label>
        <Input
          id={`${id}-last`}
          required
          autoComplete="family-name"
          maxLength={100}
          value={lastName}
          onChange={(e) => setLastName(e.target.value)}
        />
      </div>
      <div>
        <Label htmlFor={`${id}-dob`}>{t('kyc.personal.dob')}</Label>
        <Input
          id={`${id}-dob`}
          type="date"
          required
          autoComplete="bday"
          value={dob}
          aria-invalid={under18 || undefined}
          aria-describedby={under18 ? `${id}-dob-error` : undefined}
          onChange={(e) => setDob(e.target.value)}
        />
        {under18 ? (
          <FieldError id={`${id}-dob-error`}>{t('kyc.personal.under18')}</FieldError>
        ) : null}
      </div>
      <div>
        <Label htmlFor={`${id}-nat`}>{t('kyc.personal.nationality')}</Label>
        <Select
          id={`${id}-nat`}
          required
          value={nationality}
          onChange={(e) => setNationality(e.target.value)}
        >
          <option value="">{t('kyc.choose')}</option>
          {COUNTRIES.map((c) => (
            <option key={c} value={c}>
              {t(optionLabel('country', c))}
            </option>
          ))}
        </Select>
      </div>
      <div>
        <Label htmlFor={`${id}-occ`}>{t('kyc.personal.occupation')}</Label>
        <Select
          id={`${id}-occ`}
          required
          value={occupation}
          onChange={(e) => setOccupation(e.target.value)}
        >
          <option value="">{t('kyc.choose')}</option>
          {OCCUPATIONS.map((o) => (
            <option key={o} value={o}>
              {t(optionLabel('occupation', o))}
            </option>
          ))}
        </Select>
      </div>
      <div>
        <Label htmlFor={`${id}-emp`}>{t('kyc.personal.employmentStatus')}</Label>
        <Select
          id={`${id}-emp`}
          required
          value={employment}
          onChange={(e) => setEmployment(e.target.value)}
        >
          <option value="">{t('kyc.choose')}</option>
          {EMPLOYMENT.map((o) => (
            <option key={o} value={o}>
              {t(optionLabel('employment', o))}
            </option>
          ))}
        </Select>
      </div>
      {fields && !under18 ? <Alert tone="danger">{t('kyc.saveFailed')}</Alert> : null}
      <Button type="submit" className="w-full" disabled={saving}>
        {saving ? t('kyc.saving') : t('kyc.continue')}
      </Button>
    </form>
  );
}
