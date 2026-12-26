'use client';
// story: C3-01 · screen M06 (docs/mockups/screens/M06-kyc-capture.png) · 12 §6 · EC-ST-14 · Mock
// mode only: stands in for the ID provider's WebSDK behind the same props ({ token, onDone }). No
// camera is used and no photo is taken: the "capture" buttons tell the mock provider the check is
// finished (POST /api/kyc/mock-complete with the SDK token), and the provider's webhook follows as
// in production. The real Sumsub WebSDK replaces it with P9-02.
import { t } from '@nexus/i18n';
import { Alert, Button } from '@nexus/ui';
import { Camera, ScanFace } from 'lucide-react';
import { useState } from 'react';

export interface KycSdkProps {
  readonly token: string;
  readonly onDone: () => void;
  /** The mock shows the ID capture, then the selfie; the real SDK does both itself. */
  readonly stage: 'document' | 'selfie';
}

export const isMockSdkToken = (token: string) => token.startsWith('mocksdk_');

export function MockSdk({ token, onDone, stage }: KycSdkProps) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function capture() {
    if (stage === 'document') {
      onDone();
      return;
    }
    setBusy(true);
    setFailed(false);
    const res = await fetch('/api/kyc/mock-complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) onDone();
    else setFailed(true);
  }

  const Icon = stage === 'document' ? Camera : ScanFace;
  return (
    <div className="bg-card space-y-4 rounded-2xl border p-5" data-testid="mock-sdk">
      <div className="bg-muted flex aspect-[4/3] items-center justify-center rounded-xl">
        <Icon className="text-muted-foreground size-16" aria-hidden="true" />
      </div>
      <p className="text-muted-foreground text-sm">{t('kyc.mockSdk.notice')}</p>
      {failed ? <Alert tone="danger">{t('kyc.mockSdk.failed')}</Alert> : null}
      <Button type="button" className="w-full" onClick={() => void capture()} disabled={busy}>
        {busy
          ? t('kyc.mockSdk.working')
          : stage === 'document'
            ? t('kyc.mockSdk.captureDocument')
            : t('kyc.mockSdk.captureSelfie')}
      </Button>
    </div>
  );
}
