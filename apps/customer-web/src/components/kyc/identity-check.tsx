'use client';
// story: C3-01 · screens M05 (choose the ID), M06 (capture) · C3-01 AC4 · Steps 4 and 5 of 6: the
// customer picks their ID, then the ID provider's SDK takes the photo (step 4) and the selfie
// (step 5). The SDK token comes from the API (POST /api/kyc/sdk-token). After a failed check the
// customer sees only the generic retry message, never a provider label (rule 12).
import { t } from '@nexus/i18n';
import { Alert, Button, cn } from '@nexus/ui';
import { Camera, FileText, ScanFace } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { MockSdk, isMockSdkToken } from './mock-sdk';

const DOCUMENTS = [
  { key: 'PASSPORT', label: 'kyc.identity.passport', hint: 'kyc.identity.passportHint' },
  { key: 'DRIVING_LICENCE', label: 'kyc.identity.licence', hint: 'kyc.identity.licenceHint' },
  { key: 'NATIONAL_ID', label: 'kyc.identity.nationalId', hint: 'kyc.identity.nationalIdHint' },
] as const;

async function sdkToken(): Promise<string | null> {
  const res = await fetch('/api/kyc/sdk-token', { method: 'POST' }).catch(() => null);
  if (!res?.ok) return null;
  return ((await res.json()) as { token: string }).token;
}

function Sdk({
  token,
  stage,
  onDone,
}: {
  token: string;
  stage: 'document' | 'selfie';
  onDone: () => void;
}) {
  // Only the mock exists until P9-02 brings the real WebSDK behind the same props.
  if (!isMockSdkToken(token)) return <Alert tone="warning">{t('kyc.identity.unavailable')}</Alert>;
  return <MockSdk token={token} stage={stage} onDone={onDone} />;
}

export function IdentityStep({ retry }: { retry: boolean }) {
  const router = useRouter();
  const [document, setDocument] = useState<(typeof DOCUMENTS)[number]['key']>('PASSPORT');
  const [token, setToken] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  async function start() {
    setBusy(true);
    const got = await sdkToken();
    setBusy(false);
    if (got) setToken(got);
    else setFailed(true);
  }

  if (token) {
    return (
      <Sdk token={token} stage="document" onDone={() => router.push('/onboarding/kyc/capture')} />
    );
  }
  return (
    <div className="space-y-4">
      {retry ? <Alert tone="danger">{t('kyc.identity.retry')}</Alert> : null}
      <fieldset className="space-y-3">
        <legend className="sr-only">{t('kyc.identity.heading')}</legend>
        {DOCUMENTS.map((d) => (
          <label
            key={d.key}
            className={cn(
              'bg-card flex cursor-pointer items-center gap-4 rounded-2xl border p-4',
              document === d.key && 'border-primary bg-primary/5',
            )}
          >
            <span className="bg-primary/10 text-primary flex size-11 items-center justify-center rounded-xl">
              <FileText className="size-5" aria-hidden="true" />
            </span>
            <span className="flex-1">
              <span className="block font-semibold">{t(d.label)}</span>
              <span className="text-muted-foreground block text-sm">{t(d.hint)}</span>
            </span>
            <input
              type="radio"
              name="document"
              value={d.key}
              checked={document === d.key}
              onChange={() => setDocument(d.key)}
              className="accent-primary size-5"
            />
          </label>
        ))}
      </fieldset>
      <div className="bg-card rounded-2xl border p-4">
        <p className="mb-2 font-semibold">{t('kyc.identity.next')}</p>
        <p className="flex items-center gap-3 text-sm">
          <Camera className="text-primary size-5" aria-hidden="true" />
          {t('kyc.identity.nextPhoto')}
        </p>
        <p className="mt-2 flex items-center gap-3 text-sm">
          <ScanFace className="text-primary size-5" aria-hidden="true" />
          {t('kyc.identity.nextSelfie')}
        </p>
      </div>
      {failed ? <Alert tone="danger">{t('kyc.identity.unavailable')}</Alert> : null}
      <Button type="button" className="w-full" onClick={() => void start()} disabled={busy}>
        {t('kyc.continue')}
      </Button>
    </div>
  );
}

type ProviderOutcome = 'done' | 'retry' | 'slow' | 'stopped';

/** A pause that ends early, and false, when `signal` aborts. */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<boolean>((resolve) => {
    if (signal.aborted) return resolve(false);
    const timer = setTimeout(() => resolve(true), ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve(false)), { once: true });
  });

/**
 * After the selfie the provider checks the photos; the ID check counts as done only once it has
 * answered (OQ-177). Asks every `pollMs` up to `tries` times; stops at once when `signal` aborts
 * (the page was left).
 */
async function waitForProvider(
  signal: AbortSignal,
  pollMs: number,
  tries: number,
): Promise<ProviderOutcome> {
  for (let i = 0; i < tries; i += 1) {
    if (signal.aborted) return 'stopped';
    const res = await fetch('/api/kyc', { cache: 'no-store', signal }).catch(() => null);
    if (signal.aborted) return 'stopped';
    const body = res?.ok
      ? ((await res.json().catch(() => null)) as {
          status?: string;
          steps?: { key: string; done: boolean }[];
        } | null)
      : null;
    if (body?.status === 'RETRY') return 'retry';
    if (body?.steps?.find((s) => s.key === 'identity')?.done) return 'done';
    if (!(await pause(pollMs, signal))) return 'stopped';
  }
  return 'slow';
}

/** Leaves with a full page load (the client router's cache would show older answers). */
const leaveFor = (outcome: 'done' | 'retry') =>
  window.location.assign(
    outcome === 'done' ? '/onboarding/kyc/review' : '/onboarding/kyc/document',
  );

/**
 * M06. `awaiting`: the photos are already with the provider (the customer came back while it
 * answers): the page keeps asking in the background and still offers the selfie.
 */
export function SelfieStep({
  awaiting = false,
  pollMs = 2000,
}: {
  awaiting?: boolean;
  pollMs?: number;
}) {
  const [token, setToken] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'failed' | 'checking' | 'slow'>('idle');
  const stop = useRef<AbortController | null>(null);

  const watch = useCallback(
    async (tries: number) => {
      stop.current?.abort();
      const controller = new AbortController();
      stop.current = controller;
      const outcome = await waitForProvider(controller.signal, pollMs, tries);
      if (outcome === 'stopped') return outcome;
      if (outcome !== 'slow') leaveFor(outcome);
      return outcome;
    },
    [pollMs],
  );

  // Stop asking when the page is left (L2), and, when awaiting, keep asking until it is.
  useEffect(() => {
    if (awaiting) void watch(Number.POSITIVE_INFINITY);
    return () => stop.current?.abort();
  }, [awaiting, watch]);

  async function start() {
    setState('busy');
    const got = await sdkToken();
    if (got) {
      setToken(got);
      setState('idle');
    } else setState('failed');
  }

  async function finished() {
    setState('checking');
    const outcome = await watch(30);
    if (outcome === 'slow') setState('slow');
  }

  if (state === 'checking') {
    return (
      <p role="status" className="text-muted-foreground">
        {t('kyc.capture.processing')}
      </p>
    );
  }
  if (state === 'slow') return <Alert tone="info">{t('kyc.capture.slow')}</Alert>;
  if (token) return <Sdk token={token} stage="selfie" onDone={() => void finished()} />;
  return (
    <div className="space-y-4">
      {awaiting ? (
        <p role="status" className="text-muted-foreground">
          {t('kyc.capture.awaiting')}
        </p>
      ) : null}
      {state === 'failed' ? <Alert tone="danger">{t('kyc.identity.unavailable')}</Alert> : null}
      <Button
        type="button"
        className="w-full"
        onClick={() => void start()}
        disabled={state === 'busy'}
      >
        {t('kyc.continue')}
      </Button>
    </div>
  );
}
