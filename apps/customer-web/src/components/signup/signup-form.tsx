'use client';
// story: C2-01, C2-02 · screen: M02 (docs/mockups/screens/M02-signup.png) · BR-SE-02 · OQ-150
// Create an account: Personal or Business, email, mobile number, the country they live in (only the
// tenant's sending countries, C2-01 AC1), a password with its checklist, an optional marketing box and
// the required Terms box, both unticked. The server decides: length is checked here as they type;
// strength and leaked-password checks come back from the API and show against their checklist line.
import { formatRegion, t, type MessageKey } from '@nexus/i18n';
import { Alert, Button, Card, FieldError, FieldHint, Input, Label, Select, cn } from '@nexus/ui';
import { Check, Circle, X } from 'lucide-react';
import { useActionState, useEffect, useRef, useState } from 'react';

/** BR-SE-02 default; the page passes security.pwd from the API (OQ-155). */
export const PASSWORD_MIN_LENGTH = 12;

/** Characters as a person counts them (code points), not UTF-16 units. */
const characters = (s: string) => [...s].length;

export type SignupField = 'email' | 'phone' | 'password' | 'residenceCountry' | 'acceptedLegalIds';
export interface SignupFormState {
  /** Field -> the API's reason code (e.g. password: 'BREACHED'). */
  readonly fields?: Partial<Record<SignupField, string>>;
  readonly error?: 'rateLimited' | 'generic';
  /** New Terms or Privacy notice in force (after MUST_ACCEPT_CURRENT): shown and accepted instead. */
  readonly legal?: SignupLegal;
}
export type SignupAction = (state: SignupFormState, form: FormData) => Promise<SignupFormState>;

export interface SignupLegal {
  readonly termsId: string;
  readonly privacyId: string;
  readonly termsBody: string;
  readonly privacyBody: string;
}

const FIELD_ERROR: Record<string, MessageKey> = {
  TOO_SHORT: 'auth.signup.error.TOO_SHORT',
  TOO_WEAK: 'auth.signup.error.TOO_WEAK',
  BREACHED: 'auth.signup.error.BREACHED',
  INVALID_PHONE: 'auth.signup.error.INVALID_PHONE',
  NOT_A_SENDING_COUNTRY: 'auth.signup.error.NOT_A_SENDING_COUNTRY',
  MUST_ACCEPT_CURRENT: 'auth.signup.error.MUST_ACCEPT_CURRENT',
};
const fieldError = (
  code: string | undefined,
  fallback: MessageKey,
  values?: Record<string, string>,
): string | null => (code ? t(FIELD_ERROR[code] ?? fallback, values) : null);

type RuleState = 'met' | 'unmet' | 'failed' | 'later';

function Rule({ state, label }: { state: RuleState; label: string }) {
  const Icon = state === 'met' ? Check : state === 'failed' ? X : Circle;
  return (
    <li
      data-state={state}
      className={cn(
        'flex items-center gap-2 text-sm',
        state === 'met' && 'text-success',
        state === 'failed' && 'text-destructive',
        (state === 'unmet' || state === 'later') && 'text-muted-foreground',
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span>{label}</span>
      {state === 'later' ? (
        <span className="sr-only">{t('auth.signup.rule.checkedLater')}</span>
      ) : null}
    </li>
  );
}

export function SignupForm({
  action,
  sendingCountries,
  legal: initialLegal,
  passwordMinLength = PASSWORD_MIN_LENGTH,
}: {
  action: SignupAction;
  sendingCountries: readonly string[];
  legal: SignupLegal;
  /** security.pwd, from GET /v1/public/signup-options. */
  passwordMinLength?: number;
}) {
  const [state, submit, pending] = useActionState(action, {});
  const legal = state.legal ?? initialLegal;
  const min = String(passwordMinLength);
  const formRef = useRef<HTMLFormElement>(null);
  // After a refused submit the first field in error gets the focus (WCAG 3.3.1).
  useEffect(() => {
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [state]);
  // Controlled, so a refused attempt keeps what they typed (forms reset after an action).
  const [type, setType] = useState<'INDIVIDUAL' | 'BUSINESS'>('INDIVIDUAL');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [country, setCountry] = useState(sendingCountries[0] ?? '');
  const [password, setPassword] = useState('');
  // The password the server last refused, so its reason clears once they change it.
  const [refused, setRefused] = useState<string | null>(null);

  const pwReason = refused === password ? state.fields?.password : undefined;
  const lengthState: RuleState =
    pwReason === 'TOO_SHORT'
      ? 'failed'
      : characters(password) >= passwordMinLength
        ? 'met'
        : 'unmet';
  const strengthState: RuleState = pwReason === 'TOO_WEAK' ? 'failed' : 'later';
  const breachedState: RuleState = pwReason === 'BREACHED' ? 'failed' : 'later';

  const onSubmit = (form: FormData) => {
    setRefused(password);
    form.set('type', type);
    form.set('acceptedLegalIds', `${legal.termsId},${legal.privacyId}`);
    submit(form);
  };

  const errors = {
    email: fieldError(state.fields?.email, 'auth.signup.error.email'),
    phone: fieldError(state.fields?.phone, 'auth.signup.error.INVALID_PHONE'),
    country: fieldError(state.fields?.residenceCountry, 'auth.signup.error.NOT_A_SENDING_COUNTRY'),
    password: pwReason ? fieldError(pwReason, 'auth.signup.error.TOO_WEAK', { min }) : null,
    legal: fieldError(state.fields?.acceptedLegalIds, 'auth.signup.error.MUST_ACCEPT_CURRENT'),
  };

  return (
    <Card className="w-full max-w-md p-6">
      <p className="text-primary mb-4 text-sm font-semibold">{t('common.brand')}</p>
      <h1 className="mb-4 text-2xl font-bold">{t('auth.signup.title')}</h1>
      {state.error ? (
        <Alert tone="danger" className="mb-4" role="alert">
          {t(
            state.error === 'rateLimited'
              ? 'auth.signup.error.rateLimited'
              : 'auth.signup.error.generic',
          )}
        </Alert>
      ) : null}
      <form ref={formRef} action={onSubmit} className="grid gap-4" noValidate={false}>
        <fieldset className="bg-muted grid grid-cols-2 gap-1 rounded-lg p-1">
          <legend className="sr-only">{t('auth.signup.type')}</legend>
          {(['INDIVIDUAL', 'BUSINESS'] as const).map((value) => (
            <label
              key={value}
              className={cn(
                'cursor-pointer rounded-md px-3 py-2 text-center text-sm font-medium',
                'has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-2',
                type === value ? 'bg-background shadow-sm' : 'text-muted-foreground',
              )}
            >
              <input
                type="radio"
                name="accountType"
                value={value}
                checked={type === value}
                onChange={() => setType(value)}
                className="sr-only"
              />
              {t(
                value === 'INDIVIDUAL'
                  ? 'auth.signup.type.INDIVIDUAL'
                  : 'auth.signup.type.BUSINESS',
              )}
            </label>
          ))}
        </fieldset>

        <div className="grid gap-1.5">
          <Label htmlFor="signup-email">{t('auth.signup.email')}</Label>
          <Input
            id="signup-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={errors.email ? true : undefined}
            aria-describedby={errors.email ? 'signup-email-error' : undefined}
          />
          {errors.email ? <FieldError id="signup-email-error">{errors.email}</FieldError> : null}
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="signup-phone">{t('auth.signup.phone')}</Label>
          <Input
            id="signup-phone"
            name="phone"
            type="tel"
            autoComplete="tel"
            required
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            aria-invalid={errors.phone ? true : undefined}
            aria-describedby={errors.phone ? 'signup-phone-error' : 'signup-phone-hint'}
          />
          {errors.phone ? (
            <FieldError id="signup-phone-error">{errors.phone}</FieldError>
          ) : (
            <FieldHint id="signup-phone-hint">{t('auth.signup.phoneHint')}</FieldHint>
          )}
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="signup-country">{t('auth.signup.country')}</Label>
          <Select
            id="signup-country"
            name="residenceCountry"
            required
            value={country}
            onChange={(e) => setCountry(e.target.value)}
            aria-invalid={errors.country ? true : undefined}
            aria-describedby={errors.country ? 'signup-country-error' : undefined}
          >
            {sendingCountries.map((code) => (
              <option key={code} value={code}>
                {formatRegion(code)}
              </option>
            ))}
          </Select>
          {errors.country ? (
            <FieldError id="signup-country-error">{errors.country}</FieldError>
          ) : null}
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="signup-password">{t('auth.signup.password')}</Label>
          <Input
            id="signup-password"
            name="password"
            type="password"
            autoComplete="new-password"
            placeholder={t('auth.signup.passwordPlaceholder', { min })}
            minLength={passwordMinLength}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={errors.password ? true : undefined}
            aria-describedby={
              errors.password
                ? 'signup-password-rules signup-password-error'
                : 'signup-password-rules'
            }
          />
          <ul id="signup-password-rules" className="mt-1 grid gap-1" aria-live="polite">
            <Rule state={lengthState} label={t('auth.signup.rule.length', { min })} />
            <Rule state={strengthState} label={t('auth.signup.rule.strength')} />
            <Rule state={breachedState} label={t('auth.signup.rule.breached')} />
          </ul>
          {errors.password ? (
            <FieldError id="signup-password-error" role="alert">
              {errors.password}
            </FieldError>
          ) : null}
        </div>

        <div className="flex items-start gap-3">
          <input
            id="signup-marketing"
            name="marketingConsent"
            type="checkbox"
            value="true"
            className="accent-primary mt-1 size-4"
            aria-describedby="signup-marketing-hint"
          />
          <div>
            <Label htmlFor="signup-marketing">{t('auth.signup.marketing')}</Label>
            <FieldHint id="signup-marketing-hint">{t('auth.signup.marketingHint')}</FieldHint>
          </div>
        </div>

        <details className="text-sm">
          <summary className="text-primary cursor-pointer">{t('auth.signup.readTerms')}</summary>
          <p className="text-muted-foreground mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap">
            {legal.termsBody}
          </p>
        </details>
        <details className="text-sm">
          <summary className="text-primary cursor-pointer">{t('auth.signup.readPrivacy')}</summary>
          <p className="text-muted-foreground mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap">
            {legal.privacyBody}
          </p>
        </details>
        <div className="flex items-start gap-3">
          <input
            id="signup-terms"
            name="acceptTerms"
            type="checkbox"
            value="true"
            required
            className="accent-primary mt-1 size-4"
            aria-invalid={errors.legal ? true : undefined}
            aria-describedby={errors.legal ? 'signup-terms-error' : undefined}
          />
          <Label htmlFor="signup-terms">{t('auth.signup.terms')}</Label>
        </div>
        {errors.legal ? <FieldError id="signup-terms-error">{errors.legal}</FieldError> : null}

        <Button type="submit" disabled={pending}>
          {t('auth.signup.submit')}
        </Button>
        <Button asChild variant="link" className="px-0">
          <a href="/login">{t('auth.signup.haveAccount')}</a>
        </Button>
      </form>
    </Card>
  );
}
