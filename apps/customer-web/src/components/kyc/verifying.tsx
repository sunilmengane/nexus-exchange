'use client';
// story: C3-01 · screen M07 · "Verifying…" after submit: the page asks every 3 seconds (for up to two
// minutes) and moves on as soon as there is an answer: Home when approved or under review (M07's
// banner), the ID check again after a failed one (C3-01 AC4). It never shows why.
import { t } from '@nexus/i18n';
import { Loader2 } from 'lucide-react';
import { useEffect } from 'react';

// A full page load, not the client router: its cache still holds what /home answered before the
// check (a redirect into the wizard), which would send the customer back to step 1.
const go = (path: string) => window.location.replace(path);

export function VerifyingPoll({
  intervalMs = 3000,
  maxTries = 40,
}: {
  intervalMs?: number;
  maxTries?: number;
}) {
  useEffect(() => {
    let tries = 0;
    let stopped = false;
    const tick = async () => {
      tries += 1;
      const res = await fetch('/api/kyc', { cache: 'no-store' }).catch(() => null);
      const body = res?.ok ? ((await res.json()) as { status?: string }) : null;
      if (stopped) return;
      if (body?.status === 'RETRY') return go('/onboarding/kyc/identity');
      if (body?.status && body.status !== 'VERIFYING') return go('/home');
      if (tries >= maxTries) return go('/home');
      timer = setTimeout(() => void tick(), intervalMs);
    };
    let timer = setTimeout(() => void tick(), intervalMs);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [intervalMs, maxTries]);
  return (
    <div className="flex flex-col items-center gap-3 py-16 text-center" role="status">
      <Loader2 className="text-primary size-10 animate-spin" aria-hidden="true" />
      <h1 className="text-2xl font-extrabold">{t('kyc.verifying.heading')}</h1>
      <p className="text-muted-foreground">{t('kyc.verifying.intro')}</p>
    </div>
  );
}
