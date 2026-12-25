'use client';
// story: C3-01 · step 3 of 6 · The purpose of the account, the expected monthly amount and the source
// of funds, each from a list (the API's keys).
import { t } from '@nexus/i18n';
import { Alert, Button, Label, Select } from '@nexus/ui';
import { useRouter } from 'next/navigation';
import { useId, useState, type FormEvent } from 'react';
import {
  MONTHLY_BANDS,
  PURPOSES,
  SOURCES_OF_FUNDS,
  optionLabel,
  type Kyc,
} from '../../lib/kyc/wizard';
import { saveStep } from './save-step';

export function PurposeForm({ saved }: { saved: Kyc['saved']['purpose'] }) {
  const router = useRouter();
  const id = useId();
  const [purpose, setPurpose] = useState(saved?.purpose ?? '');
  const [monthly, setMonthly] = useState(saved?.expectedMonthlyBand ?? '');
  const [funds, setFunds] = useState(saved?.sourceOfFunds ?? '');
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    const result = await saveStep('purpose', {
      purpose,
      expectedMonthlyBand: monthly,
      sourceOfFunds: funds,
    });
    setSaving(false);
    if (result.ok) router.push('/onboarding/kyc/identity');
    else setFailed(true);
  }

  const select = (
    key: string,
    label: string,
    value: string,
    set: (v: string) => void,
    group: 'purpose' | 'monthly' | 'funds',
    options: readonly string[],
  ) => (
    <div>
      <Label htmlFor={`${id}-${key}`}>{label}</Label>
      <Select id={`${id}-${key}`} required value={value} onChange={(e) => set(e.target.value)}>
        <option value="">{t('kyc.choose')}</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {t(optionLabel(group, o))}
          </option>
        ))}
      </Select>
    </div>
  );

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {select('purpose', t('kyc.purpose.purpose'), purpose, setPurpose, 'purpose', PURPOSES)}
      {select('monthly', t('kyc.purpose.monthly'), monthly, setMonthly, 'monthly', MONTHLY_BANDS)}
      {select('funds', t('kyc.purpose.sourceOfFunds'), funds, setFunds, 'funds', SOURCES_OF_FUNDS)}
      {failed ? <Alert tone="danger">{t('kyc.saveFailed')}</Alert> : null}
      <Button type="submit" className="w-full" disabled={saving}>
        {saving ? t('kyc.saving') : t('kyc.continue')}
      </Button>
    </form>
  );
}
