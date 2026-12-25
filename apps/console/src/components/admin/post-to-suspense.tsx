'use client';
// story: P13-02 · screen: S11 · 10 §3 P-12 · rules 11, 14 · The Post to suspense button and its reason
// for an unexplained incoming statement line. Rendered only when the API's `actions` array offers
// POST_TO_SUSPENSE, or as the reasoned override when it offers POST_TO_SUSPENSE_OVERRIDE (an
// unmatched ledger entry of the same amount, I-B, or a pay-in provider's settlement, I-4, may be
// this money; the table shows which). The reason goes to the audit
// log. Posting twice is the same journal (API), so a double click cannot post the money twice.
import { t } from '@nexus/i18n';
import { Alert, Button, FieldError, FieldHint, Input, Label } from '@nexus/ui';
import { useActionState, useId, useState } from 'react';

export interface SuspenseState {
  error: 'reason' | 'notAllowed' | 'notPostable' | 'candidate' | 'payInProvider' | 'generic' | null;
  posted?: boolean;
}
export type SuspenseAction = (state: SuspenseState, form: FormData) => Promise<SuspenseState>;

const ERROR = {
  reason: 'admin.recon.suspense.error.reason',
  notAllowed: 'admin.recon.suspense.error.notAllowed',
  notPostable: 'admin.recon.suspense.error.notPostable',
  candidate: 'admin.recon.suspense.error.candidate',
  payInProvider: 'admin.recon.suspense.error.payInProvider',
  generic: 'admin.recon.suspense.error.generic',
} as const;

const LABELS = {
  open: 'admin.recon.suspense.open',
  reason: 'admin.recon.suspense.reason',
  hint: 'admin.recon.suspense.hint',
  confirm: 'admin.recon.suspense.confirm',
} as const;
const OVERRIDE_LABELS = {
  open: 'admin.recon.suspense.override.open',
  reason: 'admin.recon.suspense.override.reason',
  hint: 'admin.recon.suspense.override.hint',
  confirm: 'admin.recon.suspense.override.confirm',
} as const;

export function PostToSuspense({
  breakId,
  amount,
  action,
  override = false,
}: {
  breakId: string;
  /** Formatted amount for the confirm button. */
  amount: string;
  action: SuspenseAction;
  /** The API offered POST_TO_SUSPENSE_OVERRIDE: the person says why it is safe to post this money. */
  override?: boolean;
}) {
  const label = override ? OVERRIDE_LABELS : LABELS;
  const id = useId();
  const [open, setOpen] = useState(false);
  const [state, submit, pending] = useActionState(action, { error: null });
  if (state.posted) {
    return (
      <Alert tone="success" role="status">
        {t('admin.recon.suspense.done')}
      </Alert>
    );
  }
  if (!open) {
    return (
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        {t(label.open)}
      </Button>
    );
  }
  return (
    <form action={submit} className="grid min-w-64 gap-2">
      <input type="hidden" name="breakId" value={breakId} />
      {override ? <input type="hidden" name="override" value="true" /> : null}
      <Label htmlFor={`${id}-reason`}>{t(label.reason)}</Label>
      <Input
        id={`${id}-reason`}
        name="reason"
        required
        minLength={10}
        maxLength={500}
        aria-describedby={`${id}-hint${state.error ? ` ${id}-error` : ''}`}
        aria-invalid={state.error === 'reason' || undefined}
      />
      <FieldHint id={`${id}-hint`}>{t(label.hint)}</FieldHint>
      {state.error ? <FieldError id={`${id}-error`}>{t(ERROR[state.error])}</FieldError> : null}
      <Button type="submit" size="sm" disabled={pending}>
        {t(label.confirm, { amount })}
      </Button>
    </form>
  );
}
