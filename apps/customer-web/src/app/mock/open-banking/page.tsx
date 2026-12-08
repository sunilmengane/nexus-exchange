// story: C8-01, C7-08 · 12 §6 · The mock bank's approval page, standing in for the customer's own
// bank during pay by bank (local and preview only; refused in production). The customer approves or
// declines; the account holder name is what the "bank" reports back (BR-PI-04 tests).
import { formatMoney, type Money } from '@nexus/core';
import { t } from '@nexus/i18n';
import { Alert, Button, Card, Input, Label } from '@nexus/ui';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { answerMockBank } from './actions';

export const metadata: Metadata = { title: t('mock.bank.title') };
export const dynamic = 'force-dynamic';

const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : '');

export default async function MockBankPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (process.env.VERCEL_ENV === 'production') notFound();
  const raw = await searchParams;
  const amount = one(raw.amount);
  const currency = one(raw.currency);
  const money =
    /^\d+$/.test(amount) && /^[A-Z]{3}$/.test(currency)
      ? ({ minor: BigInt(amount), currency } as Money)
      : null;
  return (
    <main className="grid min-h-screen place-items-center p-4">
      <Card className="w-full max-w-sm p-6">
        <p className="text-primary mb-4 text-sm font-semibold">{t('mock.bank.brand')}</p>
        <h1 className="text-xl font-bold">{t('mock.bank.title')}</h1>
        <Alert tone="info" className="my-4">
          {t('mock.bank.notice')}
        </Alert>
        {money ? (
          <p className="mb-4 text-sm">{t('mock.bank.amount', { amount: formatMoney(money) })}</p>
        ) : null}
        <form action={answerMockBank} className="grid gap-4">
          <input type="hidden" name="reference" value={one(raw.reference)} />
          <input type="hidden" name="bank" value={one(raw.bank)} />
          <input type="hidden" name="amount" value={amount} />
          <input type="hidden" name="currency" value={currency} />
          <input type="hidden" name="return" value={one(raw.return)} />
          <div className="grid gap-1.5">
            <Label htmlFor="payerName">{t('mock.bank.payerName')}</Label>
            <Input id="payerName" name="payerName" autoComplete="off" required />
          </div>
          <Button type="submit" name="decision" value="approve">
            {t('mock.bank.approve')}
          </Button>
          <Button type="submit" name="decision" value="decline" variant="outline" formNoValidate>
            {t('mock.bank.decline')}
          </Button>
        </form>
      </Card>
    </main>
  );
}
