'use client';
// story: C11-02, C11-04, C7-08, C8-02 · screen: M15 · the buttons come only from the API's actions
// (11 §5, rule 14): Pay by card, Cancel transfer, and (C11-04) the refund of a payment that fell short
// of the total: REFUND alone, with no new rate and no failed payout to answer (OQ-97: no top-up yet).
import { formatMoney } from '@nexus/core';
import { t } from '@nexus/i18n';
import { Alert, Button } from '@nexus/ui';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import type { TransferDetail } from '../../lib/api/schemas';
import { cardPayHref } from '../../lib/pay/params';
import {
  postCancel,
  postRequoteAnswer,
  TransferRequestError,
} from '../../lib/send/transfers-client';

export function TransferActions({
  transfer,
}: {
  transfer: Pick<TransferDetail, 'id' | 'total' | 'recipient' | 'actions'>;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [refunding, setRefunding] = useState(false);
  // The refund is asked for only after the customer confirms it.
  const [confirmingRefund, setConfirmingRefund] = useState(false);
  // Rule 5: a retry of the same click repeats its key, so the refund is asked for once.
  const refundKey = useRef<string | null>(null);
  const canPay = transfer.actions.includes('PAY');
  const canCancel = transfer.actions.includes('CANCEL');
  // C11-04: the money arrived after the rate lock; the choice is made on M19. A payout that failed
  // also offers REFUND, next to CORRECT_RECIPIENT: that choice is made on M20, above the timeline.
  const canAnswerRate = transfer.actions.includes('ACCEPT_REQUOTE');
  const canRefundShort =
    transfer.actions.includes('REFUND') &&
    !transfer.actions.includes('ACCEPT_REQUOTE') &&
    !transfer.actions.includes('CORRECT_RECIPIENT');

  async function refund() {
    setRefunding(true);
    setError(null);
    refundKey.current ??= crypto.randomUUID();
    try {
      await postRequoteAnswer(transfer.id, 'refund', refundKey.current);
    } catch (e) {
      if (e instanceof TransferRequestError && e.status < 500) refundKey.current = null;
      setError(
        e instanceof TransferRequestError && e.status === 409
          ? t('requote.error.gone')
          : t('transfer.action.error'),
      );
    } finally {
      setRefunding(false);
      setConfirmingRefund(false);
      router.refresh();
    }
  }

  async function cancel() {
    setCancelling(true);
    setError(null);
    try {
      await postCancel(transfer.id);
    } catch (e) {
      setError(
        e instanceof TransferRequestError && e.status === 409
          ? t('send.locked.cannotCancel')
          : t('transfer.action.error'),
      );
    } finally {
      setCancelling(false);
      router.refresh();
    }
  }

  if (!canPay && !canCancel && !canAnswerRate && !canRefundShort && !error) return null;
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
      {canRefundShort ? (
        <>
          <Alert tone="warning">{t('topUp.body')}</Alert>
          {confirmingRefund ? (
            <div className="flex flex-col gap-2" role="group" aria-labelledby="refund-confirm">
              <p id="refund-confirm" className="text-[14px]">
                {t('payoutFailed.refund.body')}
              </p>
              <Button
                size="lg"
                onClick={() => void refund()}
                disabled={refunding}
                aria-busy={refunding}
              >
                {t('payoutFailed.refund.confirm')}
              </Button>
              <Button
                variant="ghost"
                onClick={() => setConfirmingRefund(false)}
                disabled={refunding}
              >
                {t('topUp.notNow')}
              </Button>
            </div>
          ) : (
            <Button size="lg" onClick={() => setConfirmingRefund(true)}>
              {t('topUp.refund')}
            </Button>
          )}
        </>
      ) : null}
      {canCancel ? (
        <Button variant="outline" onClick={() => void cancel()} disabled={cancelling}>
          {t('send.locked.cancel')}
        </Button>
      ) : null}
    </div>
  );
}
