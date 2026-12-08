'use client';
// story: C7-07, C7-08 · screen: W02 after "Confirm and pay": the quote is locked (rule 8) and the
// next steps are rendered ONLY from the server's `actions` array (11 §5, CLAUDE.md rule 14).
// Pay by bank (C7-08): pick the bank, then the browser goes to the bank to approve the payment; the
// bank's answer arrives by webhook (BR-PI-05) and the transfer page (M15) shows it.
import { formatMoney } from '@nexus/core';
import { t } from '@nexus/i18n';
import { Alert, Button, CountdownTimer, Label, Select } from '@nexus/ui';
import { Lock } from 'lucide-react';
import { useRef, useState } from 'react';
import type { Bank, CreatedTransfer, CustomerTransfer, PayInMethod } from '../../lib/api/schemas';
import {
  fetchBanks,
  postCancel,
  postPayByBank,
  TransferRequestError,
} from '../../lib/send/transfers-client';
import { statusText } from '../../lib/status';

type PanelState = 'locked' | 'choosingBank' | 'paying' | 'cancelled' | 'expired';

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
  const [banks, setBanks] = useState<Bank[] | null>(null);
  const [bankId, setBankId] = useState('');
  const [payError, setPayError] = useState<string | null>(null);
  const [redirecting, setRedirecting] = useState(false);
  // Rule 5: one key for this transfer's payment, reused if the customer taps again.
  const payKey = useRef<string | null>(null);

  async function startPay() {
    setPayError(null);
    if (payInMethod !== 'OPEN_BANKING') {
      setState('paying');
      return;
    }
    setState('choosingBank');
    try {
      setBanks(await fetchBanks('GB'));
    } catch {
      setPayError(t('send.bank.unavailable'));
    }
  }

  async function goToBank() {
    if (!bankId) return;
    setPayError(null);
    setRedirecting(true);
    payKey.current ??= crypto.randomUUID();
    try {
      const started = await postPayByBank(transfer.id, bankId, payKey.current);
      window.location.assign(started.redirectUrl);
    } catch (error) {
      setRedirecting(false);
      const code = error instanceof TransferRequestError ? error.code : 'UNKNOWN';
      if (code === 'QUOTE_EXPIRED') setState('expired');
      else setPayError(t('state.error.body'));
    }
  }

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

      {state === 'locked' || state === 'paying' || state === 'choosingBank' ? (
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
      {payError ? <Alert tone="danger">{payError}</Alert> : null}

      {state === 'choosingBank' ? (
        <div className="flex flex-col gap-2">
          <Label htmlFor="pay-bank">{t('send.bank.label')}</Label>
          <Select
            id="pay-bank"
            value={bankId}
            onChange={(e) => setBankId(e.target.value)}
            disabled={banks === null}
          >
            <option value="">
              {banks === null ? t('send.bank.loading') : t('send.bank.choose')}
            </option>
            {(banks ?? []).map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
          <p className="text-muted-foreground text-[13px]">{t('send.bank.hint')}</p>
          <Button size="lg" onClick={() => void goToBank()} disabled={!bankId || redirecting}>
            {t('send.bank.continue', { amount: formatMoney(transfer.quote.total) })}
          </Button>
        </div>
      ) : null}

      {state === 'locked' || state === 'paying' || state === 'choosingBank' ? (
        <div className="flex flex-col gap-2">
          {current.actions.includes('PAY') && state !== 'choosingBank' ? (
            <Button size="lg" onClick={() => void startPay()}>
              {t(PAY_LABEL[payInMethod], { amount: formatMoney(transfer.quote.total) })}
            </Button>
          ) : null}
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
