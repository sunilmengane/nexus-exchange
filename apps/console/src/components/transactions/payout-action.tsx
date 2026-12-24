'use client';
// story: P4-04 · screen: T02 drawer · 06 BR-TR-24, BR-TR-25 · OQ-77a · rules 7, 12, 14 · The Ops
// actions on a payout or a currency purchase that needs a person: try the payout again (liquidity
// came back, or it was held back), buy the currency again once after the provider refused, or say the
// partner has no such payout (a second person must approve before anything is sent). Each renders
// only when the API's `actions` array offers it. The reason goes to the audit log, never to the
// customer. The Idempotency-Key is made once when the form appears, so a double click acts once. All
// three are 🔐 actions: the first try is answered with an emailed code, then repeated once with the
// step-up token.
import { t, type MessageKey } from '@nexus/i18n';
import { Alert, Button, Card, FieldError, FieldHint, Input, Label } from '@nexus/ui';
import { StepUpForm, type StepUpResult } from '@nexus/web-auth/step-up';
import { startTransition, useActionState, useEffect, useId, useState } from 'react';

/** The `actions` entries this form serves, as the API names them. */
export const PAYOUT_ACTION_KINDS = ['RETRY_PAYOUT', 'REBOOK_FX', 'PAYOUT_NOT_FOUND'] as const;
export type PayoutActionKind = (typeof PAYOUT_ACTION_KINDS)[number];

export interface PayoutActionState {
  /** True once the API accepted the action. */
  done?: boolean;
  error: 'reason' | 'notAllowed' | 'notPossible' | 'generic' | 'stepUp' | null;
  /** With error 'stepUp': the challenge the emailed code answers. */
  challengeId?: string;
}
export type PayoutActionHandler = (
  state: PayoutActionState,
  form: FormData,
) => Promise<PayoutActionState>;
export type PayoutActionVerify = (challengeId: string, code: string) => Promise<StepUpResult>;

const key = (kind: PayoutActionKind, part: 'title' | 'help' | 'submit' | 'done'): MessageKey =>
  `console.txd.payout.${kind}.${part}` as MessageKey;

export function PayoutAction({
  transferId,
  kind,
  action,
  verifyCode,
}: {
  transferId: string;
  kind: PayoutActionKind;
  action: PayoutActionHandler;
  verifyCode?: PayoutActionVerify | undefined;
}) {
  const id = useId();
  const newKey = () => `console-payout-${crypto.randomUUID()}`;
  const [idempotencyKey, setKey] = useState(newKey);
  const [reason, setReason] = useState('');
  const [state, submit, pending] = useActionState(action, { error: null });
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => setDismissed(false), [state]);
  const send = (stepUpToken?: string) => {
    const form = new FormData();
    form.set('transferId', transferId);
    form.set('kind', kind);
    form.set('idempotencyKey', idempotencyKey);
    form.set('reason', reason);
    if (stepUpToken) form.set('stepUpToken', stepUpToken);
    startTransition(() => submit(form));
  };
  // A failed attempt may have been stored under its key; a retry is a new request with a new key.
  useEffect(() => {
    if (state.error) setKey(newKey());
  }, [state]);
  if (state.done) {
    return (
      <Alert tone="success" className="mb-4" role="status">
        {t(key(kind, 'done'))}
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
          {t(key(kind, 'title'))}
        </h3>
        <p className="text-muted-foreground text-[13px]">{t(key(kind, 'help'))}</p>
        <input type="hidden" name="transferId" value={transferId} />
        <input type="hidden" name="kind" value={kind} />
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        <div>
          <Label htmlFor={`${id}-reason`}>{t('console.txd.payout.reason')}</Label>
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
          <FieldHint id={`${id}-hint`}>{t('console.txd.payout.hint')}</FieldHint>
        </div>
        {state.error === 'reason' ? (
          <FieldError>{t('console.txd.payout.error.reason')}</FieldError>
        ) : state.error && !dismissed ? (
          <Alert tone="danger">
            {t(`console.txd.payout.error.${state.error === 'stepUp' ? 'generic' : state.error}`)}
          </Alert>
        ) : null}
        <div>
          <Button type="submit" variant="outline" disabled={pending}>
            {pending ? t('console.txd.payout.pending') : t(key(kind, 'submit'))}
          </Button>
        </div>
      </form>
    </Card>
  );
}
