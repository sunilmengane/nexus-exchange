'use client';
// story: C2-01 AC2 · screen: M03 (docs/mockups/screens/M03-otp.png) · BR-SE-02 · OQ-152 · One sign-up
// code at a time (email first, then SMS). "Resend code" waits 60 seconds after the last code was sent
// (BR-SE-02; the API refuses an earlier resend with 429, which shows here too). A correct code moves
// the page on from the server action, so nothing here decides what comes next.
import { t, type MessageKey } from '@nexus/i18n';
import { Alert, Button, Card, FieldError, Input, Label } from '@nexus/ui';
import { useActionState, useEffect, useState } from 'react';

/** BR-SE-02 resend wait when none is given; the page passes security.otp_resend_seconds (OQ-155). */
export const RESEND_SECONDS = 60;

export type VerifyChannel = 'EMAIL' | 'SMS';
export interface VerifyState {
  readonly error?: 'CODE_INVALID' | 'CODE_EXPIRED' | 'CODE_LOCKED' | 'generic';
}
export interface ResendState {
  /** When the new code was sent (ms since epoch). */
  readonly sentAt?: number;
  readonly error?: 'rateLimited' | 'generic';
}
export type VerifyAction = (state: VerifyState, form: FormData) => Promise<VerifyState>;
export type ResendAction = (state: ResendState, form: FormData) => Promise<ResendState>;

const VERIFY_ERROR: Record<NonNullable<VerifyState['error']>, MessageKey> = {
  CODE_INVALID: 'auth.signup.verify.error.CODE_INVALID',
  CODE_EXPIRED: 'auth.signup.verify.error.CODE_EXPIRED',
  CODE_LOCKED: 'auth.signup.verify.error.CODE_LOCKED',
  generic: 'auth.signup.verify.error.generic',
};

const secondsLeft = (sentAt: number, wait: number) =>
  Math.max(0, Math.ceil(wait - (Date.now() - sentAt) / 1000));
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export function VerifyForm({
  channel,
  destination,
  sentAt,
  resendSeconds = RESEND_SECONDS,
  verify,
  resend,
}: {
  channel: VerifyChannel;
  /** Masked: "a•••@mail.test" or "+44 7700 •••123". */
  destination: string;
  sentAt: number;
  /** security.otp_resend_seconds (from GET /v1/public/signup-options). */
  resendSeconds?: number;
  verify: VerifyAction;
  resend: ResendAction;
}) {
  const [verifyState, submitCode, checking] = useActionState(verify, {});
  const [resendState, submitResend, resending] = useActionState(resend, {});
  const lastSent = resendState.sentAt ?? sentAt;
  const [left, setLeft] = useState(() => secondsLeft(lastSent, resendSeconds));
  useEffect(() => {
    setLeft(secondsLeft(lastSent, resendSeconds));
    const timer = setInterval(() => setLeft(secondsLeft(lastSent, resendSeconds)), 1000);
    return () => clearInterval(timer);
  }, [lastSent, resendSeconds]);

  return (
    <Card className="w-full max-w-sm p-6">
      <p className="text-primary mb-4 text-sm font-semibold">{t('common.brand')}</p>
      <h1 className="text-2xl font-bold">{t('auth.signup.verify.title')}</h1>
      <p className="text-muted-foreground mt-1 mb-5 text-sm">
        {t(channel === 'EMAIL' ? 'auth.signup.verify.sentEMAIL' : 'auth.signup.verify.sentSMS', {
          destination,
        })}
      </p>
      {resendState.sentAt ? (
        <Alert tone="success" className="mb-4" role="status">
          {t('auth.signup.verify.resent')}
        </Alert>
      ) : null}
      {resendState.error ? (
        <Alert tone="danger" className="mb-4" role="alert">
          {t(
            resendState.error === 'rateLimited'
              ? 'auth.signup.verify.error.rateLimited'
              : 'auth.signup.verify.error.generic',
          )}
        </Alert>
      ) : null}
      {/* key: a fresh form for each channel, so the email code does not stay in the SMS box. */}
      <form key={channel} action={submitCode} className="grid gap-4">
        <input type="hidden" name="channel" value={channel} />
        <div className="grid gap-1.5">
          <Label htmlFor="verify-code">{t('auth.signup.verify.code')}</Label>
          <Input
            id="verify-code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            aria-invalid={verifyState.error ? true : undefined}
            aria-describedby={verifyState.error ? 'verify-code-error' : undefined}
          />
          {verifyState.error ? (
            <FieldError id="verify-code-error" role="alert">
              {t(VERIFY_ERROR[verifyState.error])}
            </FieldError>
          ) : null}
        </div>
        <Button type="submit" disabled={checking}>
          {t('auth.signup.verify.submit')}
        </Button>
      </form>
      <form action={submitResend} className="mt-3">
        <input type="hidden" name="channel" value={channel} />
        <Button type="submit" variant="link" className="px-0" disabled={left > 0 || resending}>
          {left > 0
            ? t('auth.signup.verify.resendIn', { time: clock(left) })
            : t('auth.signup.verify.resend')}
        </Button>
      </form>
    </Card>
  );
}
