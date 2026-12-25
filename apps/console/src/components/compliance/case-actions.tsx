'use client';
// story: P8-03 · screen: S10 · 11 §3 · rules 12, 14 · WCAG 2.2 AA · The buttons for one case, drawn
// from the API's `actions` array: a button the API does not offer is not here. Releasing, rejecting,
// freezing and unfreezing need a reason; screening again and taking the case do not. The reason goes
// to the case and the platform audit log, never to the customer or the tenant.
import { t, type MessageKey } from '@nexus/i18n';
import { Alert, Button, Card, FieldError, FieldHint, Input, Label } from '@nexus/ui';
import { useActionState, useId, useState } from 'react';

export type CaseActionName =
  | 'RELEASE'
  | 'ESCALATE'
  | 'REJECT'
  | 'FREEZE'
  | 'UNFREEZE'
  | 'UNFREEZE_REFUND'
  | 'ASSIGN'
  | 'RESCREEN';

export interface CaseFormState {
  error: 'reason' | 'notAllowed' | 'notAvailable' | 'generic' | null;
  done: 'done' | 'rescreened' | null;
}
export type CaseFormAction = (state: CaseFormState, form: FormData) => Promise<CaseFormState>;

const NEEDS_REASON: readonly CaseActionName[] = [
  'RELEASE',
  'REJECT',
  'FREEZE',
  'UNFREEZE',
  'UNFREEZE_REFUND',
];
const LABEL: Record<CaseActionName, MessageKey> = {
  RELEASE: 'console.case.action.RELEASE',
  ESCALATE: 'console.case.action.ESCALATE', // never offered to the MLRO; kept so the map is total
  REJECT: 'console.case.action.REJECT',
  FREEZE: 'console.case.action.FREEZE',
  UNFREEZE: 'console.case.action.UNFREEZE',
  UNFREEZE_REFUND: 'console.case.action.UNFREEZE_REFUND',
  ASSIGN: 'console.case.action.ASSIGN',
  RESCREEN: 'console.case.action.RESCREEN',
};

export function CaseActions({
  caseId,
  actions,
  action,
}: {
  caseId: string;
  actions: readonly CaseActionName[];
  action: CaseFormAction;
}) {
  const id = useId();
  const [state, submit, pending] = useActionState(action, { error: null, done: null });
  // Controlled, so a failed attempt does not wipe what was written (forms reset after an action).
  const [reason, setReason] = useState('');
  const offered = actions.filter((a) => a !== 'ESCALATE');
  const deciding = offered.filter((a) => NEEDS_REASON.includes(a));
  const others = offered.filter((a) => !NEEDS_REASON.includes(a));
  if (offered.length === 0) return null;
  return (
    <Card className="mb-4 p-3.5">
      <form action={submit} aria-labelledby={`${id}-title`} className="grid gap-2">
        <h3 id={`${id}-title`} className="text-sm font-bold">
          {t('console.case.actions.title')}
        </h3>
        <input type="hidden" name="caseId" value={caseId} />
        {deciding.length > 0 ? (
          <div>
            <p className="text-muted-foreground mb-2 text-[13px]">
              {t('console.case.actions.help')}
            </p>
            <Label htmlFor={`${id}-reason`}>{t('console.case.actions.reason')}</Label>
            <Input
              id={`${id}-reason`}
              name="reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={500}
              autoComplete="off"
              aria-describedby={`${id}-hint`}
              aria-invalid={state.error === 'reason' ? true : undefined}
            />
            <FieldHint id={`${id}-hint`}>{t('console.case.actions.hint')}</FieldHint>
          </div>
        ) : null}
        <div aria-live="polite">
          {state.error === 'reason' ? (
            <FieldError>{t('console.case.error.reason')}</FieldError>
          ) : state.error ? (
            <Alert tone="danger">{t(`console.case.error.${state.error}`)}</Alert>
          ) : state.done === 'rescreened' ? (
            <Alert tone="success">{t('console.case.action.rescreened')}</Alert>
          ) : state.done ? (
            <Alert tone="success">{t('console.case.action.done')}</Alert>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {[...deciding, ...others].map((a) => (
            <Button
              key={a}
              type="submit"
              name="action"
              value={a}
              disabled={pending}
              variant={a === 'REJECT' || a === 'FREEZE' ? 'destructive' : 'default'}
            >
              {pending ? t('console.case.action.pending') : t(LABEL[a])}
            </Button>
          ))}
        </div>
      </form>
    </Card>
  );
}
