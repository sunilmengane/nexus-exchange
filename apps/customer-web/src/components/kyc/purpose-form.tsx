'use client';
// story: C3-01 · step 3 of 6 · The purpose of the account, the expected monthly amount and the source
// of funds, each from a list (the API's keys).
import { t } from '@nexus/i18n';
import { Alert, Button, Label, Select } from '@nexus/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  MONTHLY_BANDS,
  PURPOSES,
  SOURCES_OF_FUNDS,
  optionLabel,
  type Kyc,
} from '../../lib/kyc/wizard';
import { FieldMessage } from './field-message';
import { focusFirstInvalid, invalidProps, matches, saveStep } from './save-step';

/** The fields this form can mark; a refusal of anything else gets the general message. */
const PATHS = ['purpose', 'expectedMonthlyBand', 'sourceOfFunds'];

export function PurposeForm({ saved }: { saved: Kyc['saved']['purpose'] }) {
  const router = useRouter();
  const id = useId();
  const [purpose, setPurpose] = useState(saved?.purpose ?? '');
  const [monthly, setMonthly] = useState(saved?.expectedMonthlyBand ?? '');
  const [funds, setFunds] = useState(saved?.sourceOfFunds ?? '');
  const [fields, setFields] = useState<{ path: string; code: string }[] | null>(null);
  const form = useRef<HTMLFormElement>(null);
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
    if (result.ok) router.push('/onboarding/kyc/document');
    else setFields(result.fields);
  }

  useEffect(() => {
    if (fields?.length) focusFirstInvalid(form.current);
  }, [fields]);

  const select = (
    key: 'purpose' | 'expectedMonthlyBand' | 'sourceOfFunds',
    label: string,
    value: string,
    set: (v: string) => void,
    group: 'purpose' | 'monthly' | 'funds',
    options: readonly string[],
  ) => (
    <div>
      <Label htmlFor={`${id}-${key}`}>{label}</Label>
      <Select
        id={`${id}-${key}`}
        required
        value={value}
        {...invalidProps(fields, id, key)}
        onChange={(e) => set(e.target.value)}
      >
        <option value="">{t('kyc.choose')}</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {t(optionLabel(group, o))}
          </option>
        ))}
      </Select>
      <FieldMessage fields={fields} formId={id} path={key} />
    </div>
  );

  const unplaced =
    fields !== null && !fields.some((f) => PATHS.some((path) => matches(f.path, path)));
  return (
    <form ref={form} onSubmit={onSubmit} className="space-y-4">
      {select('purpose', t('kyc.purpose.purpose'), purpose, setPurpose, 'purpose', PURPOSES)}
      {select(
        'expectedMonthlyBand',
        t('kyc.purpose.monthly'),
        monthly,
        setMonthly,
        'monthly',
        MONTHLY_BANDS,
      )}
      {select(
        'sourceOfFunds',
        t('kyc.purpose.sourceOfFunds'),
        funds,
        setFunds,
        'funds',
        SOURCES_OF_FUNDS,
      )}
      {unplaced ? <Alert tone="danger">{t('kyc.saveFailed')}</Alert> : null}
      <Button type="submit" className="w-full" disabled={saving}>
        {saving ? t('kyc.saving') : t('kyc.continue')}
      </Button>
    </form>
  );
}
