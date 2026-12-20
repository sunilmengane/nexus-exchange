'use client';
// story: C7-09, C11-04 · screen: M19 (docs/mockups/screens/M19-rate-expired.png) · BR-TR-12 · rule 14
// The money arrived after the rate lock and the rate moved: the customer takes the new rate or their
// money back. The buttons come only from the API's actions (11 §5): Accept and Refund. Their money
// is already with us, so unlike the card screens this says so (never "nothing has been taken").
import { formatMoney } from '@nexus/core';
import { t } from '@nexus/i18n';
import { Alert, Button, Card } from '@nexus/ui';
import { Clock } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import type { RequoteOffer } from '../../lib/api/requote-source';
import type { TransferAction } from '../../lib/api/schemas';
import {
  postRequoteAnswer,
  RequoteChangedError,
  TransferRequestError,
} from '../../lib/send/transfers-client';

export function RequoteChoice({
  transferId,
  recipientName,
  offer: firstOffer,
  actions,
}: {
  transferId: string;
  recipientName: string;
  offer: RequoteOffer;
  actions: readonly TransferAction[];
}) {
  const router = useRouter();
  // BR-TR-12: the figure the customer agrees to is the one on screen; if the rate falls again
  // before they accept, the server refuses and the fresh figure replaces it here.
  const [offer, setOffer] = useState(firstOffer);
  const [busy, setBusy] = useState<'accept' | 'refund' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Rule 5: a retry of the same click repeats its key, so it never answers twice.
  const keys = useRef<Record<'accept' | 'refund', string | null>>({ accept: null, refund: null });
  const canAccept = actions.includes('ACCEPT_REQUOTE');
  const canRefund = actions.includes('REFUND');
  const lessMinor = offer.currentReceive.minor - offer.newReceive.minor;

  async function answer(choice: 'accept' | 'refund') {
    setBusy(choice);
    setError(null);
    keys.current[choice] ??= crypto.randomUUID();
    try {
      await postRequoteAnswer(
        transferId,
        choice,
        keys.current[choice] ?? '',
        offer.newReceive.minor,
      );
      router.push(`/transfers/${transferId}`);
      router.refresh();
    } catch (e) {
      if (e instanceof RequoteChangedError) {
        // A new amount is a new request: it needs its own key.
        keys.current.accept = null;
        setOffer({
          ...offer,
          newReceive: { minor: e.newReceiveMinor, currency: offer.newReceive.currency },
          newRate: e.newRate,
        });
        setError(t('requote.error.changed'));
        setBusy(null);
        return;
      }
      keys.current[choice] =
        e instanceof TransferRequestError && e.status < 500 ? null : keys.current[choice];
      setError(
        e instanceof TransferRequestError && e.status === 409
          ? t('requote.error.gone')
          : t('state.error.body'),
      );
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto flex max-w-[520px] flex-col gap-4" aria-live="polite">
      <div className="flex flex-col items-center gap-2 text-center">
        <span className="bg-tone-warning-bg text-tone-warning-fg grid size-16 place-items-center rounded-2xl">
          <Clock className="size-7" aria-hidden="true" />
        </span>
        <h2 className="text-[26px] font-bold tracking-tight">{t('requote.title')}</h2>
        <p className="text-muted-foreground text-[15px]">{t('requote.body')}</p>
      </div>

      <Card>
        <dl className="flex items-center justify-between gap-4">
          <div>
            <dt className="text-muted-foreground text-[13px]">{t('requote.before')}</dt>
            <dd className="text-muted-foreground text-[18px] font-bold line-through">
              {formatMoney(offer.currentReceive)}
            </dd>
          </div>
          <div className="text-right">
            <dt className="text-muted-foreground text-[13px]">
              {t('requote.after', { name: recipientName })}
            </dt>
            <dd className="text-[22px] font-bold">{formatMoney(offer.newReceive)}</dd>
          </div>
        </dl>
        <p className="text-muted-foreground mt-2 text-center text-[13px]">
          {lessMinor > 0n
            ? t('requote.less', {
                amount: formatMoney({ minor: lessMinor, currency: offer.newReceive.currency }),
                from: offer.send.currency,
                rate: offer.newRate,
                currency: offer.newReceive.currency,
              })
            : t('requote.same', {
                from: offer.send.currency,
                rate: offer.newRate,
                currency: offer.newReceive.currency,
              })}
        </p>
      </Card>

      <Alert tone="info">{t('requote.paid', { amount: formatMoney(offer.send) })}</Alert>
      {error ? (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      ) : null}

      {canAccept ? (
        <Button size="lg" onClick={() => void answer('accept')} disabled={busy !== null}>
          {t('requote.accept')}
        </Button>
      ) : null}
      {canRefund ? (
        <Button variant="outline" onClick={() => void answer('refund')} disabled={busy !== null}>
          {t('requote.refund')}
        </Button>
      ) : null}
    </div>
  );
}
