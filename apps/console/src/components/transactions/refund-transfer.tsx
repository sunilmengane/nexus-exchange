'use client';
// story: T3-05 · screen: T02 drawer · 04b · rules 12, 14 · The Refund button and its reason field
// (a full refund). Rendered only when the API's `actions` array offers REFUND. The reason goes to the
// audit log, never to the customer. The Idempotency-Key is made once when the form
// appears, so a double click or a retried submit refunds once. A refund is a 🔐 action (OQ-80): the
// first try is answered with a code that was emailed to the staff member; they enter it here and the
// refund is repeated once with the step-up token.
import { t } from '@nexus/i18n';
import { Alert, Button, Card, FieldError, FieldHint, Input, Label } from '@nexus/ui';
import { StepUpForm, type StepUpResult } from '@nexus/web-auth/step-up';
import { startTransition, useActionState, useEffect, useId, useState } from 'react';

export interface RefundState {
  /** True once the API accepted the refund. */
  refunded?: boolean;
  error: 'reason' | 'notAllowed' | 'notRefundable' | 'generic' | 'stepUp' | null;
  /** With error 'stepUp': the challenge the emailed code answers. */
  challengeId?: string;
}
export type RefundAction = (state: RefundState, form: FormData) => Promise<RefundState>;
export type RefundVerify = (challengeId: string, code: string) => Promise<StepUpResult>;

export function RefundTransfer({
  transferId,
  action,
  verifyCode,
}: {
  transferId: string;
  action: RefundAction;
  verifyCode?: RefundVerify | undefined;
}) {
  const id = useId();
  const newKey = () => `console-refund-${crypto.randomUUID()}`;
  const [key, setKey] = useState(newKey);
  // Controlled, so a failed attempt does not wipe what the reviewer wrote (forms reset after an action).
  const [reason, setReason] = useState('');
  const [state, submit, pending] = useActionState(action, { error: null });
  // The staff member can back out of the code step; any new answer from the server shows again.
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => setDismissed(false), [state]);
  const send = (stepUpToken?: string) => {
    const form = new FormData();
    form.set('transferId', transferId);
    form.set('idempotencyKey', key);
    form.set('reason', reason);
    if (stepUpToken) form.set('stepUpToken', stepUpToken);
    startTransition(() => submit(form));
  };
  // A failed attempt may have been stored under its key; a retry is a new request, so it gets a
  // new key. (A successful one keeps its key: a resubmit of the same form replays it.)
  useEffect(() => {
    if (state.error) setKey(newKey());
  }, [state]);
  if (state.refunded) {
    return (
      <Alert tone="success" className="mb-4" role="status">
        {t('console.txd.refund.done')}
      </Alert>
    );
  }
  if (state.error === 'stepUp' && state.challengeId && verifyCode && !dismissed) {
    const challengeId = state.challengeId;
    return (
      <div className="mb-4">
        <StepUpForm
          verify={(code) => verifyCode(challengeId, code)}
          onVerified={(token) => send(token)}
          onRestart={() => send()}
          onCancel={() => setDismissed(true)}
        />
      </div>
    );
  }
  return (
    <Card className="mb-4 p-3.5">
      <form action={submit} aria-labelledby={`${id}-title`} className="grid gap-2">
        <h3 id={`${id}-title`} className="text-sm font-bold">
          {t('console.txd.refund.title')}
        </h3>
        <p className="text-muted-foreground text-[13px]">{t('console.txd.refund.help')}</p>
        <input type="hidden" name="transferId" value={transferId} />
        <input type="hidden" name="idempotencyKey" value={key} />
        <div>
          <Label htmlFor={`${id}-reason`}>{t('console.txd.refund.reason')}</Label>
          <Input
            id={`${id}-reason`}
            name="reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            required
            minLength={10}
            maxLength={500}
            autoComplete="off"
            aria-describedby={`${id}-hint`}
            aria-invalid={state.error === 'reason' ? true : undefined}
          />
          <FieldHint id={`${id}-hint`}>{t('console.txd.refund.hint')}</FieldHint>
        </div>
        {state.error === 'reason' ? (
          <FieldError>{t('console.txd.refund.error.reason')}</FieldError>
        ) : state.error && !dismissed ? (
          <Alert tone="danger">
            {t(`console.txd.refund.error.${state.error === 'stepUp' ? 'generic' : state.error}`)}
          </Alert>
        ) : null}
        <div>
          <Button type="submit" disabled={pending}>
            {pending ? t('console.txd.refund.pending') : t('console.txd.refund.submit')}
          </Button>
        </div>
      </form>
    </Card>
  );
}
