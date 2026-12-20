'use client';
// story: C6-02 · screens M10 (docs/mockups/screens/M10-new-recipient.png), M18 (name mismatch)
// A Nigerian bank recipient: full name as on the account, bank, 10-digit account number (the name
// is checked as soon as all ten digits are in, BR-RC-03), relationship. The server decides: a
// matching name saves as verified; a close one asks the customer to confirm; a different one is
// refused (BR-RC-09, M18); an unavailable check still saves, unverified. Each save carries an
// Idempotency-Key that changes only when the details change, so a double tap adds one recipient.
import { t, type MessageKey } from '@nexus/i18n';
import { Alert, Button, FieldError, FieldHint, Input, Label, Select, cn } from '@nexus/ui';
import { StepUpForm } from '@nexus/web-auth/step-up';
import { AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { Bank } from '../../lib/api/recipients-source';
import { verifyStepUpCode } from '../../lib/step-up/client';

const RELATIONSHIPS = ['FAMILY', 'FRIEND', 'BUSINESS', 'SELF'] as const;
type Relationship = (typeof RELATIONSHIPS)[number];
const RELATIONSHIP_LABEL: Record<Relationship, MessageKey> = {
  FAMILY: 'recipient.relationship.FAMILY',
  FRIEND: 'recipient.relationship.FRIEND',
  BUSINESS: 'recipient.relationship.BUSINESS',
  SELF: 'recipient.relationship.SELF',
};

type Check =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'found'; holder: string }
  | { kind: 'unavailable' }
  | { kind: 'invalid' };

type SaveProblem = 'mismatch' | 'partial' | 'invalid' | 'service' | 'error' | null;

/** First name and the rest, as the API stores them; null until there are two words. */
export function splitFullName(fullName: string): { firstName: string; lastName: string } | null {
  const words = fullName.trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return null;
  return { firstName: words[0] ?? '', lastName: words.slice(1).join(' ') };
}

async function problemCode(
  res: Response,
): Promise<{ code?: string; confirmable?: boolean; challengeId?: string }> {
  try {
    return (await res.json()) as { code?: string; confirmable?: boolean; challengeId?: string };
  } catch {
    return {};
  }
}

export function NewRecipientForm({ banks }: { banks: Bank[] }) {
  const router = useRouter();
  const id = useId();
  const [fullName, setFullName] = useState('');
  const [bankCode, setBankCode] = useState('');
  const [account, setAccount] = useState('');
  const [relationship, setRelationship] = useState<Relationship>('FAMILY');
  const [check, setCheck] = useState<Check>({ kind: 'idle' });
  const [problem, setProblem] = useState<SaveProblem>(null);
  const [confirmPartial, setConfirmPartial] = useState(false);
  const [saving, setSaving] = useState(false);
  // P1-03 (OQ-72): adding a recipient needs the code emailed to the customer; the save is repeated
  // once with the token, under the same Idempotency-Key.
  const [stepUp, setStepUp] = useState<{ challengeId: string } | null>(null);
  const attempt = useRef<{ body: string; key: string } | null>(null);

  const bank = banks.find((b) => b.code === bankCode);
  const names = splitFullName(fullName);

  // BR-RC-03: check the account as soon as bank and all ten digits are in.
  useEffect(() => {
    if (!bankCode || account.length !== 10) {
      setCheck({ kind: 'idle' });
      return;
    }
    const abort = new AbortController();
    setCheck({ kind: 'checking' });
    void fetch('/api/recipients/name-enquiry', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bankCode, accountNumber: account }),
      signal: abort.signal,
    })
      .then(async (res) => {
        if (res.ok) {
          const body = (await res.json()) as { status: string; accountName: string | null };
          setCheck(
            body.status === 'FOUND' && body.accountName
              ? { kind: 'found', holder: body.accountName }
              : { kind: 'unavailable' },
          );
        } else {
          const { code } = await problemCode(res);
          setCheck(
            code === 'INVALID_ACCOUNT_NUMBER' ? { kind: 'invalid' } : { kind: 'unavailable' },
          );
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) setCheck({ kind: 'unavailable' });
      });
    return () => abort.abort();
  }, [bankCode, account]);

  // Any change of details clears the last answer about them.
  useEffect(() => {
    setProblem(null);
    setConfirmPartial(false);
  }, [fullName, bankCode, account]);

  const canSave =
    !!names &&
    !!bank &&
    (check.kind === 'found' || check.kind === 'unavailable') &&
    (problem !== 'partial' || confirmPartial) &&
    problem !== 'mismatch' &&
    !saving;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    await save();
  }

  async function save(stepUpToken?: string) {
    if (!canSave || !names) return;
    const body = JSON.stringify({
      bankCode,
      accountNumber: account,
      ...names,
      relationship,
      confirmPartialMatch: problem === 'partial' && confirmPartial,
    });
    if (attempt.current?.body !== body) {
      attempt.current = { body, key: crypto.randomUUID() };
    }
    setSaving(true);
    try {
      const res = await fetch('/api/recipients', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': attempt.current.key,
          ...(stepUpToken ? { 'x-step-up-token': stepUpToken } : {}),
        },
        body,
      });
      if (res.ok) {
        router.push('/recipients');
        router.refresh();
        return;
      }
      const { code, confirmable, challengeId } = await problemCode(res);
      if (code === 'STEP_UP_REQUIRED' && challengeId) {
        setStepUp({ challengeId });
        return;
      }
      if (code === 'NAME_MISMATCH') setProblem(confirmable ? 'partial' : 'mismatch');
      else if (code === 'INVALID_ACCOUNT_NUMBER') setProblem('invalid');
      else if (code === 'PROVIDER_UNAVAILABLE') setProblem('service');
      else setProblem('error');
    } catch {
      setProblem('error');
    } finally {
      setSaving(false);
    }
  }

  const holder = check.kind === 'found' ? check.holder : '';
  const bankName = bank?.name ?? '';

  if (stepUp) {
    return (
      <StepUpForm
        verify={(code) => verifyStepUpCode(stepUp.challengeId, code)}
        onVerified={(token) => {
          setStepUp(null);
          void save(token);
        }}
        onRestart={() => {
          setStepUp(null);
          void save();
        }}
        onCancel={() => setStepUp(null)}
      />
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex max-w-[520px] flex-col gap-4" noValidate>
      <div>
        <Label htmlFor={`${id}-country`}>{t('recipients.new.sendingTo')}</Label>
        <Input id={`${id}-country`} value={t('recipients.new.country')} readOnly disabled />
      </div>

      <div>
        <Label htmlFor={`${id}-name`}>{t('recipients.new.fullName')}</Label>
        <Input
          id={`${id}-name`}
          name="fullName"
          autoComplete="off"
          placeholder={t('recipients.new.fullNamePlaceholder')}
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          aria-describedby={`${id}-name-hint`}
        />
        <FieldHint id={`${id}-name-hint`}>{t('recipients.new.fullNameHint')}</FieldHint>
      </div>

      <div>
        <Label htmlFor={`${id}-bank`}>{t('recipients.new.bank')}</Label>
        <Select
          id={`${id}-bank`}
          name="bankCode"
          value={bankCode}
          onChange={(e) => setBankCode(e.target.value)}
        >
          <option value="">{t('recipients.new.chooseBank')}</option>
          {banks.map((b) => (
            <option key={b.code} value={b.code}>
              {b.name}
            </option>
          ))}
        </Select>
      </div>

      <div>
        <Label htmlFor={`${id}-account`}>{t('recipients.new.account')}</Label>
        <Input
          id={`${id}-account`}
          name="accountNumber"
          inputMode="numeric"
          autoComplete="off"
          maxLength={10}
          placeholder={t('recipients.new.accountPlaceholder')}
          value={account}
          onChange={(e) => setAccount(e.target.value.replace(/\D/g, '').slice(0, 10))}
          aria-invalid={check.kind === 'invalid' || problem === 'mismatch' || problem === 'invalid'}
          aria-describedby={`${id}-account-status`}
          className="tracking-[0.12em] tabular-nums"
        />
        <div id={`${id}-account-status`} aria-live="polite">
          {check.kind === 'idle' ? (
            <FieldHint>{t('recipients.new.digits', { count: String(account.length) })}</FieldHint>
          ) : null}
          {check.kind === 'checking' ? (
            <FieldHint className="flex items-center gap-1.5">
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              {t('recipients.new.checking')}
            </FieldHint>
          ) : null}
          {check.kind === 'invalid' || problem === 'invalid' ? (
            <FieldError>{t('recipients.new.invalidAccount')}</FieldError>
          ) : null}
        </div>
      </div>

      {check.kind === 'found' && problem === null ? (
        <Alert tone="success">
          <CheckCircle2 aria-hidden="true" />
          <span>{t('recipients.new.holder', { bank: bankName, holder })}</span>
        </Alert>
      ) : null}
      {check.kind === 'unavailable' ? (
        <Alert tone="warning">
          <AlertTriangle aria-hidden="true" />
          <span>{t('recipients.new.unavailable')}</span>
        </Alert>
      ) : null}
      {problem === 'mismatch' ? (
        <Alert tone="danger" role="alert">
          <AlertTriangle aria-hidden="true" />
          <span>
            <b className="block">{t('recipients.new.mismatch.title')}</b>
            {t('recipients.new.mismatch.body', { bank: bankName, holder, name: fullName.trim() })}
          </span>
        </Alert>
      ) : null}
      {problem === 'partial' ? (
        <Alert tone="warning" role="alert">
          <AlertTriangle aria-hidden="true" />
          <span>
            <b className="block">{t('recipients.new.partial.title')}</b>
            {t('recipients.new.partial.body', { bank: bankName, holder })}
            <label className="mt-2 flex items-center gap-2 font-semibold">
              <input
                type="checkbox"
                checked={confirmPartial}
                onChange={(e) => setConfirmPartial(e.target.checked)}
              />
              {t('recipients.new.partial.confirm')}
            </label>
          </span>
        </Alert>
      ) : null}

      <fieldset>
        <legend className="text-muted-foreground mb-1.5 text-[12.5px] font-semibold">
          {t('recipients.new.relationship')}
        </legend>
        <div className="flex flex-wrap gap-2">
          {RELATIONSHIPS.map((r) => (
            <label
              key={r}
              className={cn(
                'cursor-pointer rounded-full border px-4 py-2 text-sm font-semibold has-[:focus-visible]:ring-2',
                relationship === r ? 'border-primary bg-tone-info-bg text-primary' : 'bg-card',
              )}
            >
              <input
                type="radio"
                name="relationship"
                value={r}
                checked={relationship === r}
                onChange={() => setRelationship(r)}
                className="sr-only"
              />
              {t(RELATIONSHIP_LABEL[r])}
            </label>
          ))}
        </div>
      </fieldset>

      {problem === 'service' || problem === 'error' ? (
        <FieldError>
          {t(problem === 'service' ? 'recipients.new.unavailableService' : 'recipients.new.error')}
        </FieldError>
      ) : null}

      <Button type="submit" disabled={!canSave} className="w-full sm:w-auto">
        {saving ? t('recipients.new.saving') : t('recipients.new.save')}
      </Button>
    </form>
  );
}
