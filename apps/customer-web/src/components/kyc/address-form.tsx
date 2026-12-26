'use client';
// story: C3-01 · step 2 of 6 · BR-KYC-08 · The home address, the date the customer moved in and,
// under `kyc.address_history_years` there, the previous address. The API decides (sending countries,
// the years setting); the form asks for the previous address as soon as the date shows it's needed.
import { t } from '@nexus/i18n';
import { Alert, Button, Input, Label, Select } from '@nexus/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  ADDRESS_COUNTRIES,
  COUNTRIES,
  needsPreviousAddress,
  optionLabel,
  type Kyc,
  type KycAddress,
} from '../../lib/kyc/wizard';
import { FieldMessage } from './field-message';
import { fieldCode, focusFirstInvalid, invalidProps, matches, saveStep } from './save-step';

/** The fields this form can mark; a refusal of anything else gets the general message. */
const PATHS = ['address', 'addressSince', 'previousAddress'];

const EMPTY: KycAddress = { line1: '', line2: '', city: '', postcode: '', country: 'GB' };

function AddressFields({
  legend,
  value,
  onChange,
  countries,
  prefix,
  fields,
}: {
  legend: string;
  value: KycAddress;
  onChange: (a: KycAddress) => void;
  countries: readonly string[];
  /** The API's path of this address: `address` or `previousAddress`. */
  prefix: 'address' | 'previousAddress';
  fields: { path: string; code: string }[] | null;
}) {
  const id = useId();
  const set = (k: keyof KycAddress) => (e: { target: { value: string } }) =>
    onChange({ ...value, [k]: e.target.value });
  return (
    <fieldset className="space-y-4">
      <legend className="mb-2 font-semibold">{legend}</legend>
      <div>
        <Label htmlFor={`${id}-l1`}>{t('kyc.address.line1')}</Label>
        <Input
          id={`${id}-l1`}
          {...invalidProps(fields, id, `${prefix}.line1`)}
          required
          maxLength={200}
          autoComplete="address-line1"
          value={value.line1}
          onChange={set('line1')}
        />
        <FieldMessage fields={fields} formId={id} path={`${prefix}.line1`} />
      </div>
      <div>
        <Label htmlFor={`${id}-l2`}>{t('kyc.address.line2')}</Label>
        <Input
          id={`${id}-l2`}
          {...invalidProps(fields, id, `${prefix}.line2`)}
          maxLength={200}
          autoComplete="address-line2"
          value={value.line2 ?? ''}
          onChange={set('line2')}
        />
        <FieldMessage fields={fields} formId={id} path={`${prefix}.line2`} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${id}-city`}>{t('kyc.address.city')}</Label>
          <Input
            id={`${id}-city`}
            {...invalidProps(fields, id, `${prefix}.city`)}
            required
            maxLength={100}
            autoComplete="address-level2"
            value={value.city}
            onChange={set('city')}
          />
          <FieldMessage fields={fields} formId={id} path={`${prefix}.city`} />
        </div>
        <div>
          <Label htmlFor={`${id}-pc`}>{t('kyc.address.postcode')}</Label>
          <Input
            id={`${id}-pc`}
            {...invalidProps(fields, id, `${prefix}.postcode`)}
            required
            maxLength={20}
            autoComplete="postal-code"
            value={value.postcode}
            onChange={set('postcode')}
          />
          <FieldMessage fields={fields} formId={id} path={`${prefix}.postcode`} />
        </div>
      </div>
      <div>
        <Label htmlFor={`${id}-country`}>{t('kyc.address.country')}</Label>
        <Select
          id={`${id}-country`}
          {...invalidProps(fields, id, `${prefix}.country`)}
          required
          value={value.country}
          onChange={set('country')}
        >
          {countries.map((c) => (
            <option key={c} value={c}>
              {t(optionLabel('country', c))}
            </option>
          ))}
        </Select>
        <FieldMessage
          fields={fields}
          formId={id}
          path={`${prefix}.country`}
          messages={{ COUNTRY_NOT_SUPPORTED: 'kyc.address.countryNotSupported' }}
        />
      </div>
    </fieldset>
  );
}

export function AddressForm({
  saved,
  today,
  years,
}: {
  saved: Kyc['saved']['address'];
  today: string;
  years: number;
}) {
  const router = useRouter();
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [address, setAddress] = useState<KycAddress>(saved?.address ?? EMPTY);
  const [since, setSince] = useState(saved?.addressSince ?? '');
  const [previous, setPrevious] = useState<KycAddress>(saved?.previousAddress ?? EMPTY);
  const [fields, setFields] = useState<{ path: string; code: string }[] | null>(null);
  const [saving, setSaving] = useState(false);
  const askPrevious =
    needsPreviousAddress(since, today, years) ||
    (fields ? fieldCode(fields, 'previousAddress') === 'REQUIRED' : false);

  const clean = (a: KycAddress) => ({ ...a, line2: a.line2?.trim() ? a.line2 : undefined });
  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    const result = await saveStep('address', {
      address: clean(address),
      addressSince: since,
      previousAddress: askPrevious ? clean(previous) : null,
    });
    setSaving(false);
    if (result.ok) router.push('/onboarding/kyc/purpose');
    else setFields(result.fields);
  }

  useEffect(() => {
    if (fields?.length) focusFirstInvalid(form.current);
  }, [fields]);

  // A refusal the form cannot point at a field (or the network) gets the general message; a
  // previous address the API asks for (REQUIRED) opens its fields instead.
  const unplaced =
    fields !== null && !fields.some((f) => PATHS.some((path) => matches(f.path, path)));
  return (
    <form ref={form} onSubmit={onSubmit} className="space-y-6">
      <AddressFields
        legend={t('kyc.address.heading')}
        value={address}
        onChange={setAddress}
        countries={ADDRESS_COUNTRIES}
        prefix="address"
        fields={fields}
      />
      <div>
        <Label htmlFor={`${id}-since`}>{t('kyc.address.since')}</Label>
        <Input
          id={`${id}-since`}
          type="date"
          required
          max={today}
          value={since}
          {...invalidProps(fields, id, 'addressSince')}
          onChange={(e) => setSince(e.target.value)}
        />
        <FieldMessage
          fields={fields}
          formId={id}
          path="addressSince"
          messages={{ IN_FUTURE: 'kyc.address.inFuture' }}
        />
      </div>
      {askPrevious ? (
        <div className="space-y-2">
          <p className="text-muted-foreground text-sm">
            {t('kyc.address.previousIntro', { years: String(years) })}
          </p>
          <AddressFields
            legend={t('kyc.address.previous')}
            value={previous}
            onChange={setPrevious}
            countries={COUNTRIES}
            prefix="previousAddress"
            fields={fields}
          />
        </div>
      ) : null}
      {unplaced ? <Alert tone="danger">{t('kyc.saveFailed')}</Alert> : null}
      <Button type="submit" className="w-full" disabled={saving}>
        {saving ? t('kyc.saving') : t('kyc.continue')}
      </Button>
    </form>
  );
}
