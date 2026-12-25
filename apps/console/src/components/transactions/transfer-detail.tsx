// story: T3-02 · screen: T02 drawer (docs/mockups/tenant-console.html, txDrawer) · rules 1, 11, 12
// The body of the transfer panel: who, the quote snapshot, the staff timeline, payout attempts and
// compliance status. Everything shown comes from the API's staff view: no raw states, no compliance
// reasons (rule 12), masked account and instrument (rule 11). Action buttons render from the API
// `actions` array (T3-03: RELEASE for a hold first line may release; P8-03: ESCALATE to hand it on);
// notes with the transfer notes story.
import { formatWhen, hasMessage, t, type MessageKey } from '@nexus/i18n';
import { Alert, Card, InitialsAvatar, MoneyText, RateDisplay, StatusChip, cn } from '@nexus/ui';
import { Check, CircleAlert, X } from 'lucide-react';
import NextLink from 'next/link';
import type { ReactNode } from 'react';
import type { TenantTransferDetail } from '../../lib/api/schemas';
import { CountryTag, PAY_IN } from './transactions-table';
import { PayoutAction, type PayoutActionHandler } from './payout-action';
import { PAYOUT_ACTION_KINDS } from './payout-action-kinds';
import { RefundTransfer, type RefundAction } from './refund-transfer';
import { EscalateHold, type EscalateAction } from './escalate-hold';
import { ReleaseHold, type ReleaseAction, type ReleaseVerify } from './release-hold';

type Step = TenantTransferDetail['timeline'][number];
type Attempt = TenantTransferDetail['payoutAttempts'][number];

const ACTOR: Record<Step['actor']['type'], MessageKey> = {
  CUSTOMER: 'console.txd.actor.CUSTOMER',
  STAFF: 'console.txd.actor.STAFF',
  SYSTEM: 'console.txd.actor.SYSTEM',
  PARTNER: 'console.txd.actor.PARTNER',
};
const STEP: Record<Step['state'], MessageKey> = {
  DONE: 'console.txd.step.DONE',
  CURRENT: 'console.txd.step.CURRENT',
  FAILED: 'console.txd.step.FAILED',
};
const RESULT: Record<Attempt['result'], { key: MessageKey; tone: 'info' | 'success' | 'danger' }> =
  {
    SUBMITTED: { key: 'console.txd.result.SUBMITTED', tone: 'info' },
    ACCEPTED: { key: 'console.txd.result.ACCEPTED', tone: 'success' },
    REJECTED: { key: 'console.txd.result.REJECTED', tone: 'danger' },
  };
const COMPLIANCE_TONE = {
  NOT_CHECKED: 'neutral',
  CHECKING: 'info',
  IN_REVIEW: 'warning',
  CLEARED: 'success',
  CLOSED: 'neutral',
} as const;

/** "by Grace Hopper"; "by staff" when the API has no display name for a staff member. */
export function actorText(actor: Step['actor']): string {
  if (actor.name === null && actor.type === 'STAFF') return t('console.txd.actor.STAFF_UNNAMED');
  if (actor.name === null && actor.type === 'CUSTOMER') {
    return t('console.txd.actor.CUSTOMER_UNNAMED');
  }
  return t(ACTOR[actor.type], { name: actor.name ?? '' });
}

/** Unknown event names from a newer API read as a neutral step rather than breaking the panel. */
export function eventText(event: string): string {
  const key = `staff.transfer.event.${event}`;
  return hasMessage(key) ? t(key) : t('staff.transfer.status.processing');
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mb-4">
      <h3 className="mb-2 text-sm font-bold">{title}</h3>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3 border-b py-2.5 text-[13.5px] last:border-b-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-semibold tabular-nums">{children}</dd>
    </div>
  );
}

export function TransferDetail({
  detail,
  now,
  customerHref,
  release,
  escalate,
  refund,
  payoutAction,
  verifyCode,
}: {
  detail: TenantTransferDetail;
  /** The server action behind the Release button; without it no action button renders. */
  release?: ReleaseAction;
  /** The server action behind "Hand on for review" (P8-03); renders only from `actions`. */
  escalate?: EscalateAction;
  /** The server action behind the Refund button (T3-05); the button renders only from `actions`. */
  refund?: RefundAction;
  /** The server action behind the payout actions (P4-04); each renders only from `actions`. */
  payoutAction?: PayoutActionHandler;
  /** Checks the emailed step-up code the release asks for (OQ-80). */
  verifyCode?: ReleaseVerify;
  now: Date;
  /** Customer 360 link (T2-02); without it the name is plain text. */
  customerHref?: string;
}) {
  const { quote, recipient, compliance } = detail;
  const rejected = detail.payoutAttempts.find((a) => a.result === 'REJECTED');
  return (
    <>
      {release && detail.actions.includes('RELEASE') ? (
        <ReleaseHold transferId={detail.id} action={release} verifyCode={verifyCode} />
      ) : null}
      {escalate && detail.actions.includes('ESCALATE') ? (
        <EscalateHold transferId={detail.id} action={escalate} />
      ) : null}
      {refund && detail.actions.includes('REFUND') ? (
        <RefundTransfer transferId={detail.id} action={refund} verifyCode={verifyCode} />
      ) : null}
      {payoutAction
        ? PAYOUT_ACTION_KINDS.filter((kind) => detail.actions.includes(kind)).map((kind) => (
            <PayoutAction
              key={kind}
              transferId={detail.id}
              kind={kind}
              action={payoutAction}
              verifyCode={verifyCode}
            />
          ))
        : null}
      {detail.refund ? (
        <Alert tone="info" className="mb-4" role="status">
          {t('console.txd.refund.status', { status: detail.refund.status })}
        </Alert>
      ) : null}
      {rejected && detail.staffStatus.group === 'NEEDS_ACTION' ? (
        <Alert tone="danger" className="mb-4">
          <CircleAlert aria-hidden="true" />
          <div>
            <b>{t('console.txd.payoutRejected', { bank: recipient.bankName })}</b>
            {rejected.partnerMessage ? ` ${rejected.partnerMessage}` : null}
          </div>
        </Alert>
      ) : null}

      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Card className="gap-1 p-3">
          <small className="text-muted-foreground">{t('console.txd.customer')}</small>
          <div className="flex items-center gap-2">
            <InitialsAvatar
              name={detail.customer.name}
              tone="warning"
              className="size-7 text-[11px]"
            />
            {customerHref ? (
              <NextLink href={customerHref} className="text-primary font-bold hover:underline">
                {detail.customer.name}
              </NextLink>
            ) : (
              <b>{detail.customer.name}</b>
            )}
            <CountryTag code={detail.customer.country} />
          </div>
        </Card>
        <Card className="gap-1 p-3">
          <small className="text-muted-foreground">{t('console.txd.recipient')}</small>
          <div>
            <b>{recipient.name}</b> <CountryTag code={recipient.country} />
            <br />
            <small className="text-muted-foreground">
              {recipient.bankName} · {recipient.accountMasked} ·{' '}
              {recipient.nameCheck === 'MATCHED'
                ? t('console.txd.nameChecked')
                : t('console.txd.nameNotChecked')}
            </small>
          </div>
        </Card>
      </div>

      <Section title={t('console.txd.quote')}>
        <Card className="px-3.5 py-1">
          <dl>
            <Row label={t('console.txd.customerSent')}>
              <MoneyText minor={detail.send.minor} currency={detail.send.currency} />
            </Row>
            <Row label={t('console.txd.fee')}>
              <MoneyText minor={quote.fee.minor} currency={quote.fee.currency} />
            </Row>
            <Row label={t('console.txd.total')}>
              <MoneyText minor={quote.total.minor} currency={quote.total.currency} />
            </Row>
            <Row label={t('console.txd.paidBy')}>
              {t(PAY_IN[detail.payInMethod])}
              {detail.payment.instrument ? ` · ${detail.payment.instrument}` : null}
            </Row>
            <Row label={t('console.txd.rate')}>
              <RateDisplay rate={quote.customerRate} decimals={2}>
                {(rate) =>
                  t('console.txd.rateLine', {
                    from: detail.send.currency,
                    rate,
                    to: detail.receive.currency,
                  })
                }
              </RateDisplay>
            </Row>
            <Row label={t('console.txd.tenantRevenue')}>
              <MoneyText
                minor={quote.tenantRevenue.minor}
                currency={quote.tenantRevenue.currency}
                className="text-tone-success-fg"
              />
            </Row>
            {quote.clientRevenue ? (
              <Row label={t('console.txd.clientMargin')}>
                <MoneyText
                  minor={quote.clientRevenue.minor}
                  currency={quote.clientRevenue.currency}
                />
              </Row>
            ) : null}
            <Row label={t('console.txd.recipientGets')}>
              <MoneyText minor={detail.receive.minor} currency={detail.receive.currency} />
            </Row>
          </dl>
        </Card>
      </Section>

      <Section title={t('console.txd.timeline')}>
        <Card className="px-3.5 py-3">
          <ol className="grid gap-3">
            {detail.timeline.map((step, i) => (
              <li key={`${step.event}-${i}`} className="flex gap-3">
                <span
                  className={cn(
                    'mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border-2',
                    step.state === 'DONE' && 'border-primary bg-primary text-primary-foreground',
                    step.state === 'FAILED' &&
                      'border-tone-danger-fg bg-tone-danger-fg text-background',
                    step.state === 'CURRENT' && 'border-primary',
                  )}
                >
                  {step.state === 'DONE' ? <Check className="size-3" aria-hidden="true" /> : null}
                  {step.state === 'FAILED' ? <X className="size-3" aria-hidden="true" /> : null}
                  <span className="sr-only">{t(STEP[step.state])}</span>
                </span>
                <span className="min-w-0">
                  <b className="block text-[13.5px]">{eventText(step.event)}</b>
                  <small className="text-muted-foreground">
                    {formatWhen(step.at, now)} · {actorText(step.actor)}
                  </small>
                </span>
              </li>
            ))}
          </ol>
        </Card>
      </Section>

      <Section title={t('console.txd.payouts')}>
        {detail.payoutAttempts.length === 0 ? (
          <p className="text-muted-foreground text-[13.5px]">{t('console.txd.payoutsNone')}</p>
        ) : (
          <Card className="px-3.5 py-1">
            <ul>
              {detail.payoutAttempts.map((a) => (
                <li
                  key={a.attempt}
                  className="flex items-start justify-between gap-3 border-b py-2.5 text-[13.5px] last:border-b-0"
                >
                  <span>
                    <b className="block">
                      {t('console.txd.attempt', { n: String(a.attempt), partner: a.partner })}
                    </b>
                    <small className="text-muted-foreground">
                      {t('console.txd.partnerRef', { ref: a.partnerRef })} · {formatWhen(a.at, now)}
                      {a.partnerMessage ? ` · ${a.partnerMessage}` : null}
                    </small>
                  </span>
                  <StatusChip tone={RESULT[a.result].tone}>{t(RESULT[a.result].key)}</StatusChip>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </Section>

      <Section title={t('console.txd.compliance')}>
        <div className="flex flex-wrap items-center gap-2 text-[13.5px]">
          <StatusChip tone={COMPLIANCE_TONE[compliance.status]}>
            {t(`staff.compliance.${compliance.status}`)}
          </StatusChip>
          {compliance.caseRef ? (
            <span className="text-muted-foreground">
              {t('console.txd.case', { ref: compliance.caseRef })}
            </span>
          ) : null}
        </div>
      </Section>
    </>
  );
}
