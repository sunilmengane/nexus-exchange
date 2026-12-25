// story: C11-03 · screen: M16 (docs/mockups/screens/M16-delivered.png) · BR-TX-02 · rules 12, 14
// The receipt of a delivered transfer: what the recipient got and when, what was sent, the fee, the
// rate, how it was paid, the reference and the total paid (BR-TX-01 data), with the agent disclosure
// (G-01) and where to complain. Amounts come from the API's quote snapshot and ledger, never worked
// out here. Printing it is the download for now (OQ-100).
import { formatMoney, formatRate } from '@nexus/core';
import { formatDateTime, t, type MessageKey } from '@nexus/i18n';
import { Button, Card, MoneyText } from '@nexus/ui';
import { Check } from 'lucide-react';
import NextLink from 'next/link';
import type { ReactNode } from 'react';
import type { Receipt as ReceiptData, TenantConfig } from '../../lib/api/schemas';
import { PrintButton } from './print-button';

const PAID_WITH: Record<ReceiptData['payInMethod'], MessageKey> = {
  OPEN_BANKING: 'send.method.bank',
  CARD: 'send.method.card',
  WALLET: 'send.method.wallet',
};

export function Receipt({ receipt, tenant }: { receipt: ReceiptData; tenant: TenantConfig }) {
  const { recipient } = receipt;
  const decimals = receipt.rate.split('.')[1]?.length ?? 0;
  return (
    <div className="flex max-w-[560px] flex-col gap-3.5">
      <Card className="text-center">
        <span className="bg-tone-success-bg text-tone-success-fg mx-auto mb-3 grid size-16 place-items-center rounded-full">
          <Check className="size-8" aria-hidden="true" />
        </span>
        <h2 className="text-[34px] leading-tight font-bold tracking-tight">
          {t('track.delivered.title', { amount: formatMoney(receipt.receive) })}
        </h2>
        <p className="text-muted-foreground mt-1">
          {recipient.bankName
            ? t('receipt.deliveredTo', {
                name: recipient.name,
                bank: recipient.bankName,
                time: formatDateTime(receipt.deliveredAt),
              })
            : t('receipt.deliveredToName', {
                name: recipient.name,
                time: formatDateTime(receipt.deliveredAt),
              })}
        </p>
        <p className="mt-3 font-semibold">{tenant.brandName}</p>
      </Card>

      <Card>
        <dl className="divide-border divide-y text-[14px]">
          <Row label={t('transfer.column.youSent')}>
            <MoneyText minor={receipt.send.minor} currency={receipt.send.currency} />
          </Row>
          <Row label={t('quote.fee')}>
            <MoneyText minor={receipt.fee.minor} currency={receipt.fee.currency} />
          </Row>
          <Row label={t('quote.rate')}>
            {t('quote.rateLine', {
              from: receipt.send.currency,
              rate: formatRate(receipt.rate, decimals),
              to: receipt.receive.currency,
            })}
          </Row>
          <Row label={t('receipt.recipient')}>
            {recipient.bankName && recipient.accountLast4
              ? t('receipt.recipientLine', {
                  name: recipient.name,
                  bank: recipient.bankName,
                  last4: recipient.accountLast4,
                })
              : recipient.name}
          </Row>
          <Row label={t('receipt.paidWith')}>{t(PAID_WITH[receipt.payInMethod])}</Row>
          <Row label={t('transfer.column.reference')}>{receipt.ref}</Row>
          <Row label={t('track.totalPaid')} strong>
            <MoneyText minor={receipt.paid.minor} currency={receipt.paid.currency} />
          </Row>
        </dl>
      </Card>

      <p className="text-muted-foreground text-xs">{tenant.principalDisclosure}</p>
      <p className="text-muted-foreground text-xs">
        {t('receipt.complaints', { brand: tenant.brandName, contact: tenant.complaintsContact })}
      </p>

      <div className="flex flex-col gap-2 print:hidden">
        <Button asChild size="lg">
          <NextLink href="/send">{t('track.sendAgain')}</NextLink>
        </Button>
        <PrintButton />
      </div>
    </div>
  );
}

function Row({
  label,
  children,
  strong,
}: {
  label: string;
  children: ReactNode;
  strong?: boolean;
}) {
  return (
    <div className="flex justify-between gap-3 py-2.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={strong ? 'text-base font-bold' : 'font-semibold'}>{children}</dd>
    </div>
  );
}
