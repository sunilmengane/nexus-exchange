'use client';
// story: C8-02 · The mock 3-D Secure page's two buttons (dev only).
import { t } from '@nexus/i18n';
import { Button } from '@nexus/ui';
import { useState } from 'react';

export function MockChallenge({
  reference,
  returnPath,
}: {
  reference: string;
  returnPath: string;
}) {
  const [busy, setBusy] = useState(false);
  async function answer(passed: boolean) {
    setBusy(true);
    await fetch('/api/cards/mock/challenge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reference, passed }),
    }).catch(() => undefined);
    window.location.assign(returnPath);
  }
  if (busy) return <p aria-live="polite">{t('card.challenge.done')}</p>;
  return (
    <div className="flex gap-3">
      <Button type="button" onClick={() => answer(true)} disabled={!reference}>
        {t('card.challenge.approve')}
      </Button>
      <Button type="button" variant="outline" onClick={() => answer(false)} disabled={!reference}>
        {t('card.challenge.decline')}
      </Button>
    </div>
  );
}
