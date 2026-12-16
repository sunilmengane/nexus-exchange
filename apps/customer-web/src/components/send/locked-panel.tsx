'use client';
// story: C7-07, C7-08 · screen: W02 after "Confirm and pay": the quote is locked (rule 8) and the
// next steps are rendered ONLY from the server's `actions` array (11 §5, CLAUDE.md rule 14).
import { formatMoney } from '@nexus/core';
import { t } from '@nexus/i18n';
import { Alert, Button, CountdownTimer } from '@nexus/ui';
import { Lock } from 'lucide-react';
import NextLink from 'next/link';
import { useState } from 'react';
import type { CreatedTransfer, CustomerTransfer, PayInMethod } from '../../lib/api/schemas';
import { cardPayHref } from '../../lib/pay/params';
import { postCancel, TransferRequestError } from '../../lib/send/transfers-client';
import { statusText } from '../../lib/status';

type PanelState = 'locked' | 'paying' | 'cancelled' | 'expired';

const PAY_LABEL: Record<PayInMethod, 'send.pay.bank' | 'send.pay.card' | 'send.pay.wallet'> = {
  OPEN_BANKING: 'send.pay.bank',
  CARD: 'send.pay.card',
  WALLET: 'send.pay.wallet',
};

export function LockedPanel({
  transfer,
  payInMethod,
  onStartAgain,
}: {
  transfer: CreatedTransfer;
  payInMethod: PayInMethod;
  onStartAgain: () => void;
}) {
  const [state, setState] = useState<PanelState>('locked');
  const [current, setCurrent] = useState<CustomerTransfer>(transfer);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  async function cancel() {
    setCancelling(true);
    setCancelError(null);
    try {
      setCurrent(await postCancel(transfer.id));
      setState('cancelled');
    } catch (error) {
      setCancelError(
        error instanceof TransferRequestError && error.code === 'ACTION_NOT_ALLOWED'
          ? t('send.locked.cannotCancel')
          : t('state.error.body'),
      );
    } finally {
      setCancelling(false);
    }
  }

  return (
    <div className="flex flex-col gap-3" aria-live="polite">
      <p className="text-muted-foreground text-[13px]">
        {t('send.locked.reference', { ref: transfer.ref })} · {statusText(current)}
      </p>

      {state === 'locked' || state === 'paying' ? (
        <div className="bg-muted flex items-center gap-2 rounded-lg px-3 py-2.5 text-sm">
          <Lock className="size-4" aria-hidden="true" />
          <CountdownTimer
            expiresAt={new Date(transfer.lockExpiresAt)}
            onExpire={() => setState('expired')}
          >
            {(time, expired) => (expired ? t('quote.lockExpired') : t('quote.lockedFor', { time }))}
          </CountdownTimer>
        </div>
      ) : null}

      {state === 'paying' ? <Alert tone="info">{t('send.locked.previewNoPayments')}</Alert> : null}
      {state === 'cancelled' ? <Alert tone="success">{t('send.locked.cancelled')}</Alert> : null}
      {state === 'expired' ? <Alert tone="warning">{t('quote.lockExpired')}</Alert> : null}
      {cancelError ? <Alert tone="danger">{cancelError}</Alert> : null}

      {state === 'locked' || state === 'paying' ? (
        <div className="flex flex-col gap-2">
          {!current.actions.includes('PAY') ? null : payInMethod === 'CARD' ? (
            <Button asChild size="lg">
              <NextLink
                href={cardPayHref({
                  id: transfer.id,
                  totalMinor: transfer.quote.total.minor,
                  recipientName: transfer.recipient.name,
                })}
              >
                {t(PAY_LABEL.CARD, { amount: formatMoney(transfer.quote.total) })}
              </NextLink>
            </Button>
          ) : (
            <Button size="lg" onClick={() => setState('paying')}>
              {t(PAY_LABEL[payInMethod], { amount: formatMoney(transfer.quote.total) })}
            </Button>
          )}
          {current.actions.includes('CANCEL') ? (
            <Button variant="outline" onClick={() => void cancel()} disabled={cancelling}>
              {t('send.locked.cancel')}
            </Button>
          ) : null}
        </div>
      ) : (
        <Button variant="outline" onClick={onStartAgain}>
          {state === 'expired' ? t('send.locked.newQuote') : t('send.locked.startAgain')}
        </Button>
      )}
    </div>
  );
}
