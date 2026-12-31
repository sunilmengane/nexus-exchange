'use client';
// story: C9-07 · screen: M23 · BR-WL-12 · EC-WL-01 · The wallet pay step: the balance now, this
// transfer and what is left after; one Pay button, then the step-up code (13 §3); a short wallet
// offers a top-up of exactly the difference (Task 8) and comes back here with the same lock.
import { formatMoney, toDecimalString, toMinor, type WalletCurrency } from '@nexus/core';
import { t, type MessageKey } from '@nexus/i18n';
import { Alert, Button, Card, MoneyText } from '@nexus/ui';
import { StepUpForm } from '@nexus/web-auth/step-up';
import { Wallet } from 'lucide-react';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { PayError, payFromWallet } from '../../lib/pay/card-client';
import { verifyStepUpCode } from '../../lib/step-up/client';

interface Props {
  transferId: string;
  /** The wallet paid from: the transfer's send currency. */
  currency: WalletCurrency;
  /** Minor units as strings (rule 1): display only, the API charges the transfer's own total. */
  totalMinor: string;
  availableMinor: string;
  recipientName: string;
}

const ERROR: Partial<Record<string, MessageKey>> = {
  INSUFFICIENT_FUNDS: 'walletPay.error.insufficient',
  QUOTE_EXPIRED: 'walletPay.error.expired',
};

type Phase =
  | { kind: 'form' }
  | { kind: 'paying' }
  | { kind: 'stepUp'; challengeId: string }
  | { kind: 'short'; shortMinor: bigint };

export function WalletPayForm(props: Props) {
  const router = useRouter();
  const total = toMinor(props.totalMinor);
  const available = toMinor(props.availableMinor);
  const money = (minor: bigint) => formatMoney({ minor, currency: props.currency });
  const [phase, setPhase] = useState<Phase>(
    available < total ? { kind: 'short', shortMinor: total - available } : { kind: 'form' },
  );
  const [error, setError] = useState<string | null>(null);
  // One key per payment: the repeat after the step-up is the same request (rule 5).
  const key = useRef<string>(crypto.randomUUID());

  async function submit(stepUpToken?: string) {
    setPhase({ kind: 'paying' });
    setError(null);
    try {
      const outcome = await payFromWallet(props.transferId, key.current, stepUpToken);
      if (outcome.status === 'SHORTFALL') {
        setPhase({ kind: 'short', shortMinor: toMinor(outcome.shortfall?.amountMinor ?? '0') });
        return;
      }
      router.push(`/transfers/${props.transferId}`);
    } catch (e) {
      if (e instanceof PayError && e.code === 'STEP_UP_REQUIRED' && e.challengeId) {
        setPhase({ kind: 'stepUp', challengeId: e.challengeId });
        return;
      }
      const code = e instanceof PayError ? e.code : 'UNKNOWN';
      key.current = crypto.randomUUID();
      setError(t(ERROR[code] ?? 'walletPay.error.generic'));
      setPhase({ kind: 'form' });
    }
  }

  if (phase.kind === 'stepUp') {
    const { challengeId } = phase;
    return (
      <StepUpForm
        verify={(code) => verifyStepUpCode(challengeId, code)}
        onVerified={(token) => void submit(token)}
        onRestart={() => void submit()}
        onCancel={() => setPhase({ kind: 'form' })}
      />
    );
  }

  const left = available - total;
  return (
    <div className="grid max-w-xl gap-3.5">
      <Card>
        <dl className="divide-border divide-y text-[15px]">
          <div className="flex justify-between py-2.5">
            <dt className="text-muted-foreground">{t('walletPay.balanceNow')}</dt>
            <dd className="font-semibold">
              <MoneyText minor={available} currency={props.currency} />
            </dd>
          </div>
          <div className="flex justify-between py-2.5">
            <dt className="text-muted-foreground">{t('walletPay.youPay')}</dt>
            <dd className="font-semibold">{`−${money(total)}`}</dd>
          </div>
          {left >= 0n ? (
            <div className="flex justify-between py-2.5">
              <dt className="text-muted-foreground">{t('walletPay.balanceAfter')}</dt>
              <dd className="font-bold">
                <MoneyText minor={left} currency={props.currency} />
              </dd>
            </div>
          ) : null}
        </dl>
      </Card>
      {error ? (
        <Alert tone="danger" role="alert">
          <span>{error}</span>
        </Alert>
      ) : null}
      {phase.kind === 'short' ? (
        <Card>
          <h2 className="font-semibold">{t('walletPay.short.title')}</h2>
          <p className="text-muted-foreground mt-1 mb-3 text-[14px]">
            {t('walletPay.short.body', { amount: money(phase.shortMinor) })}
          </p>
          <Button asChild>
            <NextLink
              href={`/wallet/add?amount=${toDecimalString({ minor: phase.shortMinor, currency: props.currency })}`}
            >
              {t('walletPay.short.topUp', { amount: money(phase.shortMinor) })}
            </NextLink>
          </Button>
        </Card>
      ) : (
        <Button size="lg" onClick={() => void submit()} disabled={phase.kind === 'paying'}>
          <Wallet aria-hidden="true" />
          {phase.kind === 'paying'
            ? t('walletPay.paying')
            : t('walletPay.pay', { amount: money(total) })}
        </Button>
      )}
    </div>
  );
}
