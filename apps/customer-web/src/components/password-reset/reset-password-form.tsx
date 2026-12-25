'use client';
// story: C2-05 · screen: /forgot-password/reset (23 route map; no mockup, built from the design
// system) · BR-SE-02 · The link's token is read from the URL fragment, which browsers never send to a
// server. Step 1 texts a code to the account's phone; step 2 takes the code and the new password.
// Calls go through this website's own /api/password-reset/* (the server adds the tenant's host).
import { t, type MessageKey } from '@nexus/i18n';
import { Alert, Button, FieldError, FieldHint, Input, Label } from '@nexus/ui';
import NextLink from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';

type Step = 'start' | 'code' | 'expired';
type FieldErrors = Partial<Record<'smsCode' | 'newPassword' | 'confirm', MessageKey>>;

const PASSWORD_REASONS = new Set(['TOO_SHORT', 'TOO_WEAK', 'BREACHED']);

async function post(path: string, body: unknown) {
  return fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function ResetPasswordForm({
  onDone = (to: string) => window.location.assign(to),
}: {
  /** Test seam: where to go once the password is changed. */
  onDone?: (to: string) => void;
}) {
  const [token, setToken] = useState<string | null>(null);
  const [step, setStep] = useState<Step>('start');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<MessageKey | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});

  useEffect(() => {
    const value = window.location.hash.replace(/^#/, '');
    // The token lives in memory from here on: not in the address bar, the history or a bookmark.
    if (value) window.history.replaceState(null, '', window.location.pathname);
    if (value) setToken(value);
    else setStep('expired');
  }, []);

  async function sendCode() {
    if (!token) return;
    setBusy(true);
    setProblem(null);
    try {
      const res = await post('/api/password-reset/code', { token });
      if (res.status === 202) setStep('code');
      else if (res.status === 404) setStep('expired');
      else if (res.status === 403) setProblem('forgot.reset.noPhone');
      else if (res.status === 429) setProblem('forgot.reset.tooMany');
      else setProblem('forgot.reset.error');
    } catch {
      setProblem('forgot.reset.error');
    } finally {
      setBusy(false);
    }
  }

  async function complete(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) return;
    const form = new FormData(event.currentTarget);
    const smsCode = String(form.get('smsCode') ?? '').trim();
    const newPassword = String(form.get('newPassword') ?? '');
    if (newPassword !== String(form.get('confirm') ?? '')) {
      setErrors({ confirm: 'forgot.reset.mismatch' });
      return;
    }
    setBusy(true);
    setProblem(null);
    setErrors({});
    try {
      const res = await post('/api/password-reset/complete', { token, smsCode, newPassword });
      if (res.status === 204) return onDone('/login?reset=1');
      if (res.status === 404) return setStep('expired');
      if (res.status === 429) return setProblem('forgot.reset.tooMany');
      if (res.status === 400) {
        const body = (await res.json().catch(() => ({}))) as {
          fields?: { path: string; code: string }[];
        };
        const field = body.fields?.[0];
        if (field?.path === 'newPassword' && PASSWORD_REASONS.has(field.code)) {
          return setErrors({ newPassword: `forgot.reset.${field.code}` as MessageKey });
        }
        return setErrors({ smsCode: 'forgot.reset.wrongCode' });
      }
      setProblem('forgot.reset.error');
    } catch {
      setProblem('forgot.reset.error');
    } finally {
      setBusy(false);
    }
  }

  if (step === 'expired') {
    return (
      <div className="grid gap-4">
        <Alert tone="warning" role="alert">
          {t('forgot.reset.expired')}
        </Alert>
        <Button asChild>
          <NextLink href="/forgot-password">{t('forgot.reset.newLink')}</NextLink>
        </Button>
      </div>
    );
  }

  return (
    <div className="grid gap-4">
      {problem ? (
        <Alert tone="danger" role="alert">
          {t(problem)}
        </Alert>
      ) : null}
      {step === 'start' ? (
        <>
          <p className="text-muted-foreground text-sm">{t('forgot.reset.codeIntro')}</p>
          <Button type="button" onClick={sendCode} disabled={busy || !token}>
            {t('forgot.reset.sendCode')}
          </Button>
        </>
      ) : (
        <form onSubmit={complete} className="grid gap-4" noValidate>
          <Field
            id="smsCode"
            label={t('forgot.reset.code')}
            error={errors.smsCode}
            input={{ inputMode: 'numeric', autoComplete: 'one-time-code', maxLength: 6 }}
          />
          <Field
            id="newPassword"
            label={t('forgot.reset.password')}
            hint={t('forgot.reset.passwordHint')}
            error={errors.newPassword}
            input={{ type: 'password', autoComplete: 'new-password' }}
          />
          <Field
            id="confirm"
            label={t('forgot.reset.confirm')}
            error={errors.confirm}
            input={{ type: 'password', autoComplete: 'new-password' }}
          />
          <Button type="submit" disabled={busy}>
            {t('forgot.reset.submit')}
          </Button>
        </form>
      )}
    </div>
  );
}

function Field({
  id,
  label,
  hint,
  error,
  input,
}: {
  id: string;
  label: string;
  hint?: string;
  error: MessageKey | undefined;
  input: React.ComponentProps<'input'>;
}) {
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null]
    .filter(Boolean)
    .join(' ');
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        name={id}
        required
        aria-invalid={error ? true : undefined}
        {...(describedBy ? { 'aria-describedby': describedBy } : {})}
        {...input}
      />
      {hint ? <FieldHint id={`${id}-hint`}>{hint}</FieldHint> : null}
      {error ? <FieldError id={`${id}-error`}>{t(error)}</FieldError> : null}
    </div>
  );
}
