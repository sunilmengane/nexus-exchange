'use client';
// story: C11-02, C7-08, C8-02 · screen: M15 · the buttons come only from the API's actions (11 §5,
// rule 14): Pay by card and Cancel transfer.
import { formatMoney } from '@nexus/core';
import { t } from '@nexus/i18n';
import { Alert, Button } from '@nexus/ui';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { TransferDetail } from '../../lib/api/schemas';
import { cardPayHref } from '../../lib/pay/params';
import { postCancel, TransferRequestError } from '../../lib/send/transfers-client';

export function TransferActions({
  transfer,
}: {
  transfer: Pick<TransferDetail, 'id' | 'total' | 'recipient' | 'actions'>;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const canPay = transfer.actions.includes('PAY');
  const canCancel = transfer.actions.includes('CANCEL');
  // C11-04: the money arrived after the rate lock; the choice is made on M19. A payout that failed
  // also offers REFUND, next to CORRECT_RECIPIENT: that choice is made on M20, above the timeline.
  const canAnswerRate =
    transfer.actions.includes('ACCEPT_REQUOTE') ||
    (transfer.actions.includes('REFUND') && !transfer.actions.includes('CORRECT_RECIPIENT'));

  async function cancel() {
    setCancelling(true);
    setError(null);
    try {
      await postCancel(transfer.id);
    } catch (e) {
      setError(
        e instanceof TransferRequestError && e.status === 409
          ? t('send.locked.cannotCancel')
          : t('state.error.body'),
      );
    } finally {
      setCancelling(false);
      router.refresh();
    }
  }

  if (!canPay && !canCancel && !canAnswerRate && !error) return null;
  return (
    <div className="flex flex-col gap-2">
      {error ? (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      ) : null}
      {canPay ? (
        <Button asChild size="lg">
          <NextLink
            href={cardPayHref({
              id: transfer.id,
              totalMinor: transfer.total.minor,
              recipientName: transfer.recipient.name,
            })}
          >
            {t('send.pay.card', { amount: formatMoney(transfer.total) })}
          </NextLink>
        </Button>
      ) : null}
      {canAnswerRate ? (
        <Button asChild size="lg">
          <NextLink href={`/send/expired?transfer=${encodeURIComponent(transfer.id)}`}>
            {t('requote.review')}
          </NextLink>
        </Button>
      ) : null}
      {canCancel ? (
        <Button variant="outline" onClick={() => void cancel()} disabled={cancelling}>
          {t('send.locked.cancel')}
        </Button>
      ) : null}
    </div>
  );
}
