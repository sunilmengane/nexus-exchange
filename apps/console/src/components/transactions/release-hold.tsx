'use client';
// story: T3-03 · screen: T02 drawer · 04b T4-03 · rules 12, 14 · The Release button and its reason
// field for a screening hold. Rendered only when the API's `actions` array offers RELEASE. The reason
// goes to the audit log, never to the customer. The Idempotency-Key is made once when the form
// appears, so a double click or a retried submit releases once.
import { t } from '@nexus/i18n';
import { Alert, Button, Card, FieldError, FieldHint, Input, Label } from '@nexus/ui';
import { useActionState, useId, useState } from 'react';

export interface ReleaseState {
  /** i18n key of what went wrong; null before the first try. */
  error: 'reason' | 'notFirstLine' | 'notAllowed' | 'notReleasable' | 'generic' | null;
}
export type ReleaseAction = (state: ReleaseState, form: FormData) => Promise<ReleaseState>;

export function ReleaseHold({ transferId, action }: { transferId: string; action: ReleaseAction }) {
  const id = useId();
  const [key] = useState(() => `console-release-${crypto.randomUUID()}`);
  const [state, submit, pending] = useActionState(action, { error: null });
  return (
    <Card className="mb-4 p-3.5">
      <form action={submit} aria-labelledby={`${id}-title`} className="grid gap-2">
        <h3 id={`${id}-title`} className="text-sm font-bold">
          {t('console.txd.release.title')}
        </h3>
        <p className="text-muted-foreground text-[13px]">{t('console.txd.release.help')}</p>
        <input type="hidden" name="transferId" value={transferId} />
        <input type="hidden" name="idempotencyKey" value={key} />
        <div>
          <Label htmlFor={`${id}-reason`}>{t('console.txd.release.reason')}</Label>
          <Input
            id={`${id}-reason`}
            name="reason"
            required
            minLength={10}
            maxLength={500}
            autoComplete="off"
            aria-describedby={`${id}-hint`}
            aria-invalid={state.error === 'reason' ? true : undefined}
          />
          <FieldHint id={`${id}-hint`}>{t('console.txd.release.hint')}</FieldHint>
        </div>
        {state.error === 'reason' ? (
          <FieldError>{t('console.txd.release.error.reason')}</FieldError>
        ) : state.error ? (
          <Alert tone="danger">{t(`console.txd.release.error.${state.error}`)}</Alert>
        ) : null}
        <div>
          <Button type="submit" disabled={pending}>
            {pending ? t('console.txd.release.pending') : t('console.txd.release.submit')}
          </Button>
        </div>
      </form>
    </Card>
  );
}
