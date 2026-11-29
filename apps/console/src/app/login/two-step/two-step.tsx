'use client';
// story: P1-05 · Two-step sign-in in the browser: use the account's verified TOTP factor, or enrol a
// new one (QR code and key, shown once); then challenge and verify the code. Success raises the
// session to AAL2 and continues to where the person was going.
import { t } from '@nexus/i18n';
import { Alert, Button, Card, Input, Label } from '@nexus/ui';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { createSupabaseBrowser } from '../../../lib/supabase/browser';

type Setup =
  | { kind: 'loading' }
  | { kind: 'verify'; factorId: string }
  | { kind: 'enrol'; factorId: string; qr: string; secret: string };

export function TwoStep({
  supabaseUrl,
  supabaseKey,
  next,
}: {
  supabaseUrl: string;
  supabaseKey: string;
  next: string;
}) {
  const supabase = useMemo(
    () => createSupabaseBrowser(supabaseUrl, supabaseKey),
    [supabaseUrl, supabaseKey],
  );
  const router = useRouter();
  const [setup, setSetup] = useState<Setup>({ kind: 'loading' });
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const { data } = await supabase.auth.mfa.listFactors();
      const verified = data?.totp.find((f) => f.status === 'verified');
      if (verified) {
        if (!cancelled) setSetup({ kind: 'verify', factorId: verified.id });
        return;
      }
      // An unfinished enrolment from an earlier visit cannot show its QR again: start over.
      for (const f of data?.all ?? []) {
        if (f.factor_type === 'totp' && f.status !== 'verified') {
          await supabase.auth.mfa.unenroll({ factorId: f.id });
        }
      }
      const { data: enrolled } = await supabase.auth.mfa.enroll({ factorType: 'totp' });
      if (!cancelled && enrolled) {
        setSetup({
          kind: 'enrol',
          factorId: enrolled.id,
          qr: enrolled.totp.qr_code,
          secret: enrolled.totp.secret,
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [supabase]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (setup.kind === 'loading') return;
    setBusy(true);
    setFailed(false);
    const code = String(new FormData(event.currentTarget).get('code') ?? '').trim();
    const { error } = await supabase.auth.mfa.challengeAndVerify({
      factorId: setup.factorId,
      code,
    });
    setBusy(false);
    if (error) {
      setFailed(true);
      return;
    }
    router.replace(next);
    router.refresh();
  }

  async function signOut() {
    await supabase.auth.signOut({ scope: 'local' });
    router.replace('/login');
  }

  return (
    <Card className="w-full max-w-sm p-6">
      <h1 className="text-xl font-bold">{t('console.twoStep.title')}</h1>
      {setup.kind === 'loading' ? (
        <p className="text-muted-foreground mt-2 text-sm" role="status">
          {t('console.twoStep.loading')}
        </p>
      ) : (
        <>
          <p className="text-muted-foreground mt-1 mb-4 text-sm">
            {setup.kind === 'enrol'
              ? t('console.twoStep.enrolBody')
              : t('console.twoStep.verifyBody')}
          </p>
          {setup.kind === 'enrol' ? (
            <div className="mb-4 grid justify-items-center gap-2">
              {/* Supabase returns the QR as an SVG data URL: nothing is fetched from elsewhere. */}
              <img src={setup.qr} alt={t('console.twoStep.qrAlt')} width={180} height={180} />
              <p className="text-muted-foreground text-xs">{t('console.twoStep.secretLabel')}</p>
              <code className="bg-muted rounded px-2 py-1 text-xs break-all">{setup.secret}</code>
            </div>
          ) : null}
          {failed ? (
            <Alert tone="danger" className="mb-4" role="alert">
              {t('console.twoStep.failed')}
            </Alert>
          ) : null}
          <form onSubmit={onSubmit} className="grid gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="code">{t('console.twoStep.code')}</Label>
              <Input
                id="code"
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                required
              />
            </div>
            <Button type="submit" disabled={busy}>
              {t('console.twoStep.submit')}
            </Button>
          </form>
        </>
      )}
      <Button variant="link" className="mt-3 px-0" onClick={() => void signOut()}>
        {t('console.twoStep.signOut')}
      </Button>
    </Card>
  );
}
