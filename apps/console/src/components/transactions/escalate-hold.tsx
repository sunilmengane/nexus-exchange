'use client';
// story: P8-03 · screen: T02 drawer · 07 §9 · EC-CO-06 · rules 12, 14 · WCAG 2.2 AA · The first
// line's "hand on" for a hold it may not or will not decide (a screening potential match is always
// handed on). Rendered only when the API's `actions` array offers ESCALATE. The reason goes to the
// audit log, never to the customer. The Idempotency-Key is made once when the form appears, so a
// double click hands it on once; a failed try gets a new one. Not 🔐: nothing moves but the review.
import { t } from '@nexus/i18n';
import { Alert, Button, Card, FieldError, FieldHint, Input, Label } from '@nexus/ui';
import { useActionState, useEffect, useId, useState } from 'react';

export interface EscalateState {
  escalated?: boolean;
  error: 'reason' | 'notFirstLine' | 'notAllowed' | 'notAvailable' | 'generic' | null;
}
export type EscalateAction = (state: EscalateState, form: FormData) => Promise<EscalateState>;

export function EscalateHold({
  transferId,
  action,
}: {
  transferId: string;
  action: EscalateAction;
}) {
  const id = useId();
  const newKey = () => `console-escalate-${crypto.randomUUID()}`;
  const [key, setKey] = useState(newKey);
  const [reason, setReason] = useState('');
  const [state, submit, pending] = useActionState(action, { error: null });
  useEffect(() => {
    if (state.error) setKey(newKey());
  }, [state]);
  if (state.escalated) {
    return (
      <Alert tone="success" className="mb-4" role="status">
        {t('console.txd.escalate.done')}
      </Alert>
    );
  }
  return (
    <Card className="mb-4 p-3.5">
      <form action={submit} aria-labelledby={`${id}-title`} className="grid gap-2">
        <h3 id={`${id}-title`} className="text-sm font-bold">
          {t('console.txd.escalate.title')}
        </h3>
        <p className="text-muted-foreground text-[13px]">{t('console.txd.escalate.help')}</p>
        <input type="hidden" name="transferId" value={transferId} />
        <input type="hidden" name="idempotencyKey" value={key} />
        <div>
          <Label htmlFor={`${id}-reason`}>{t('console.txd.escalate.reason')}</Label>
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
          <FieldHint id={`${id}-hint`}>{t('console.txd.escalate.hint')}</FieldHint>
        </div>
        {state.error === 'reason' ? (
          <FieldError>{t('console.txd.escalate.error.reason')}</FieldError>
        ) : state.error ? (
          <Alert tone="danger">{t(`console.txd.escalate.error.${state.error}`)}</Alert>
        ) : null}
        <div>
          <Button type="submit" variant="secondary" disabled={pending}>
            {pending ? t('console.txd.escalate.pending') : t('console.txd.escalate.submit')}
          </Button>
        </div>
      </form>
    </Card>
  );
}
