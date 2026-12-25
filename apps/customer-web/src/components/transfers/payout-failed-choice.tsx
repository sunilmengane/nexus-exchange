'use client';
// story: C11-04 · screen: M20 (docs/mockups/screens/M20-payout-failed.png) · BR-TR-25, BR-TR-26 · rules 12, 14
// The bank could not pay the account (or the payout came back): the money is safe and the customer
// either picks another recipient of their own or takes the money back. The two choices appear only
// when the API offers them in `actions`. Nothing here says why the payout failed beyond "the bank
// could not pay this account" (rule 12: no compliance wording).
import { t } from '@nexus/i18n';
import { Alert, Button, Card } from '@nexus/ui';
import { RefreshCcw, ShieldCheck, UserRound } from 'lucide-react';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import type { Recipient, TransferAction } from '../../lib/api/schemas';
import { postFailureChoice, TransferRequestError } from '../../lib/send/transfers-client';

type Choice = 'REFUND' | 'CORRECT_RECIPIENT';

export function PayoutFailedChoice({
  transferId,
  recipients,
  actions,
}: {
  transferId: string;
  /** The customer's own recipients the API says can be paid (verified). */
  recipients: readonly Recipient[];
  actions: readonly TransferAction[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState<Choice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Rule 5: a retry of the same click repeats its key, so it never answers twice.
  const keys = useRef(new Map<string, string>());
  const canFix = actions.includes('CORRECT_RECIPIENT');
  const canRefund = actions.includes('REFUND');
  const usable = recipients.filter((r) => r.customerStatus.canSend);

  async function answer(choice: Choice, recipientId?: string) {
    setBusy(true);
    setError(null);
    const slot = `${choice}:${recipientId ?? ''}`;
    const key = keys.current.get(slot) ?? crypto.randomUUID();
    keys.current.set(slot, key);
    try {
      await postFailureChoice(transferId, choice, key, recipientId);
      router.refresh();
    } catch (e) {
      if (e instanceof TransferRequestError && e.status < 500) keys.current.delete(slot);
      setError(
        e instanceof TransferRequestError && e.status === 400
          ? t('payoutFailed.error.unusable')
          : e instanceof TransferRequestError && e.status === 409
            ? t('payoutFailed.error.gone')
            : t('state.error.body'),
      );
      setBusy(false);
    }
  }

  if (!canFix && !canRefund) return null;
  return (
    <section
      aria-labelledby="payout-failed-title"
      className="flex flex-col gap-3"
      aria-live="polite"
    >
      <h2 id="payout-failed-title" className="sr-only">
        {t('payoutFailed.title')}
      </h2>
      <Alert tone="info">
        <span className="flex items-start gap-2">
          <ShieldCheck className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
          <span>{t('payoutFailed.safe')}</span>
        </span>
      </Alert>
      {error ? (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      ) : null}
      <p className="text-muted-foreground text-[15px]">{t('payoutFailed.question')}</p>

      {canFix ? (
        <Card>
          <button
            type="button"
            className="flex w-full items-center gap-3 text-left"
            aria-expanded={open === 'CORRECT_RECIPIENT'}
            onClick={() => setOpen(open === 'CORRECT_RECIPIENT' ? null : 'CORRECT_RECIPIENT')}
          >
            <span className="bg-tone-info-bg text-tone-info-fg grid size-11 place-items-center rounded-xl">
              <UserRound className="size-5" aria-hidden="true" />
            </span>
            <span>
              <span className="block text-[17px] font-bold">{t('payoutFailed.fix.title')}</span>
              <span className="text-muted-foreground block text-[14px]">
                {t('payoutFailed.fix.body')}
              </span>
            </span>
          </button>
          {open === 'CORRECT_RECIPIENT' ? (
            <div className="mt-3 flex flex-col gap-2">
              {usable.length === 0 ? (
                <>
                  <p className="text-muted-foreground text-[14px]">{t('payoutFailed.fix.none')}</p>
                  <Button asChild variant="outline">
                    <NextLink href="/recipients/new">{t('payoutFailed.fix.add')}</NextLink>
                  </Button>
                </>
              ) : (
                <>
                  <p className="text-[14px] font-medium">{t('payoutFailed.fix.pick')}</p>
                  {usable.map((r) => (
                    <Button
                      key={r.id}
                      variant="outline"
                      disabled={busy}
                      onClick={() => void answer('CORRECT_RECIPIENT', r.id)}
                    >
                      {t('payoutFailed.fix.confirm', {
                        name: r.name,
                        bank: r.bankName,
                        last4: r.accountLast4,
                      })}
                    </Button>
                  ))}
                </>
              )}
            </div>
          ) : null}
        </Card>
      ) : null}

      {canRefund ? (
        <Card>
          <button
            type="button"
            className="flex w-full items-center gap-3 text-left"
            aria-expanded={open === 'REFUND'}
            onClick={() => setOpen(open === 'REFUND' ? null : 'REFUND')}
          >
            <span className="bg-tone-danger-bg text-tone-danger-fg grid size-11 place-items-center rounded-xl">
              <RefreshCcw className="size-5" aria-hidden="true" />
            </span>
            <span>
              <span className="block text-[17px] font-bold">{t('payoutFailed.refund.title')}</span>
              <span className="text-muted-foreground block text-[14px]">
                {t('payoutFailed.refund.body')}
              </span>
            </span>
          </button>
          {open === 'REFUND' ? (
            <div className="mt-3">
              <Button disabled={busy} onClick={() => void answer('REFUND')}>
                {t('payoutFailed.refund.confirm')}
              </Button>
            </div>
          ) : null}
        </Card>
      ) : null}
    </section>
  );
}
