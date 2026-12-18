'use client';
// story: P1-03 · 11 §3 (STEP_UP_REQUIRED, /me/step-up/{id}/verify) · 13 §2 · OQ-72, OQ-80 · WCAG 2.2 AA
// The code entry step both websites show when the API asks for a step-up: a 6-digit code that was
// emailed to the person. The caller supplies how the code is checked (the customer website calls
// its own route, the console a server action); this shows the answer. Wrong codes say how many tries
// are left; a dead challenge offers a new code. The code is never kept after it is sent.
import { t } from '@nexus/i18n';
import { Alert, Button, Card, Input, Label } from '@nexus/ui';
import { useId, useRef, useState, type FormEvent } from 'react';

export type StepUpResult =
  | { readonly kind: 'ok'; readonly token: string }
  /** Wrong code; `remaining` tries left when the API said so. */
  | { readonly kind: 'wrong'; readonly remaining: number | null }
  /** Too many wrong codes, or the code ran out: a new one is needed. */
  | { readonly kind: 'dead' }
  | { readonly kind: 'error' };

/** Maps the API's answer to POST /v1/me/step-up/{id}/verify (status and JSON body) to a result. */
export function stepUpResultOf(status: number, body: unknown): StepUpResult {
  const data = (body ?? {}) as { token?: unknown; remainingAttempts?: unknown };
  if (status === 200 && typeof data.token === 'string') return { kind: 'ok', token: data.token };
  if (status === 400) {
    return {
      kind: 'wrong',
      remaining: typeof data.remainingAttempts === 'number' ? data.remainingAttempts : null,
    };
  }
  if (status === 404 || status === 429) return { kind: 'dead' };
  return { kind: 'error' };
}

/** The problem body of a 403 STEP_UP_REQUIRED: the challenge to answer, or null for any other. */
export function challengeOf(status: number, body: unknown): string | null {
  const data = (body ?? {}) as { code?: unknown; challengeId?: unknown };
  return status === 403 && data.code === 'STEP_UP_REQUIRED' && typeof data.challengeId === 'string'
    ? data.challengeId
    : null;
}

export interface StepUpFormProps {
  /** Checks the code with the API. */
  verify: (code: string) => Promise<StepUpResult>;
  /** The right code was entered: repeat the action with this token. */
  onVerified: (token: string) => void;
  onCancel: () => void;
  /** Asks for a new code (repeats the action without a token). */
  onRestart: () => void;
}

export function StepUpForm({ verify, onVerified, onCancel, onRestart }: StepUpFormProps) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<StepUpResult | null>(null);
  const input = useRef<HTMLInputElement>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = input.current?.value.trim() ?? '';
    if (!/^\d{6}$/.test(code)) {
      setProblem({ kind: 'wrong', remaining: null });
      return;
    }
    setBusy(true);
    setProblem(null);
    const result = await verify(code).catch((): StepUpResult => ({ kind: 'error' }));
    setBusy(false);
    if (result.kind === 'ok') {
      onVerified(result.token);
      return;
    }
    if (input.current) input.current.value = '';
    setProblem(result);
    if (result.kind !== 'dead') input.current?.focus();
  }

  const dead = problem?.kind === 'dead';
  return (
    <Card className="w-full max-w-sm p-6" role="group" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="text-lg font-bold">
        {t('stepUp.title')}
      </h2>
      <p className="text-muted-foreground mt-1 mb-4 text-sm">{t('stepUp.body')}</p>
      {problem && problem.kind !== 'ok' ? (
        <Alert tone="danger" className="mb-4" role="alert">
          {problem.kind === 'wrong'
            ? problem.remaining === null
              ? t('stepUp.wrong')
              : t('stepUp.wrongCount', { remaining: String(problem.remaining) })
            : problem.kind === 'dead'
              ? t('stepUp.dead')
              : t('stepUp.error')}
        </Alert>
      ) : null}
      {dead ? (
        <div className="flex gap-2">
          <Button type="button" onClick={onRestart}>
            {t('stepUp.restart')}
          </Button>
          <Button type="button" variant="outline" onClick={onCancel}>
            {t('stepUp.cancel')}
          </Button>
        </div>
      ) : (
        <form onSubmit={(e) => void onSubmit(e)} className="grid gap-4" noValidate>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-code`}>{t('stepUp.code')}</Label>
            <Input
              id={`${id}-code`}
              ref={input}
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              autoFocus
              aria-invalid={problem?.kind === 'wrong'}
            />
          </div>
          <div className="flex gap-2">
            <Button type="submit" disabled={busy}>
              {busy ? t('stepUp.checking') : t('stepUp.submit')}
            </Button>
            <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
              {t('stepUp.cancel')}
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
