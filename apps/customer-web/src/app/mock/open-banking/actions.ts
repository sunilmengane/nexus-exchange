'use server';
// story: C8-01, C7-08 · 12 §6 (mock scenarios) · BR-PI-05 · The mock bank's answer: it sends the
// provider webhooks to the API the way the pay-by-bank provider would (Standard Webhooks HMAC with
// the local mock secret), then sends the customer back to the return URL. Local and preview only:
// refused in production, and without the mock secret it does nothing.
import { createHash, createHmac } from 'node:crypto';
import { redirect } from 'next/navigation';

const PROVIDER = 'mock-open-banking';
const sha = (s: string, n: number) => createHash('sha256').update(s).digest('hex').slice(0, n);
const paymentId = (reference: string) => `mockob_${sha(`ob:${reference}`, 24)}`;

/** Only back to this website: the return URL came through the browser. */
function safeReturn(raw: string): string {
  try {
    const url = new URL(raw, 'http://localhost');
    return url.pathname.startsWith('/transfers/') ? `${url.pathname}${url.search}` : '/home';
  } catch {
    return '/home';
  }
}

export async function answerMockBank(form: FormData): Promise<void> {
  const secret = process.env.MOCK_OPEN_BANKING_WEBHOOK_SECRET;
  const api = process.env.NEXUS_API_URL;
  if (process.env.VERCEL_ENV === 'production' || !secret || !api) redirect('/home');
  const reference = String(form.get('reference') ?? '');
  const bank = String(form.get('bank') ?? '');
  const amount = String(form.get('amount') ?? '');
  const currency = String(form.get('currency') ?? '');
  const payerName = String(form.get('payerName') ?? '').trim();
  const approved = form.get('decision') === 'approve';
  const back = safeReturn(String(form.get('return') ?? ''));
  if (!/^[0-9a-f-]{36}$/.test(reference) || !/^\d+$/.test(amount) || !/^[A-Z]{3}$/.test(currency)) {
    redirect(back);
  }

  const providerPaymentId = paymentId(reference);
  const events =
    !approved || bank === 'mock-bank-reject'
      ? [
          {
            type: 'payment.failed',
            eventId: `mockevt_fail_${sha(reference, 16)}`,
            providerPaymentId,
            reference,
            failureReason: 'authorization_failed',
          },
        ]
      : [
          {
            type: 'payment.executed',
            eventId: `mockevt_exec_${sha(reference, 16)}`,
            providerPaymentId,
            reference,
          },
          ...(bank === 'mock-bank-unknown'
            ? []
            : [
                {
                  type: 'payment.settled',
                  eventId: `mockevt_settle_${sha(reference, 16)}`,
                  providerPaymentId,
                  reference,
                  amount: { minor: amount, currency },
                  payerName: payerName || null,
                  payerAccount: '00-00-00 00000000',
                },
              ]),
        ];
  const body = JSON.stringify({ events });
  const id = `mockevt_${sha(body, 16)}`;
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac('sha256', secret).update(`${id}.${ts}.${body}`).digest('base64');
  await fetch(new URL(`/v1/webhooks/${PROVIDER}`, api), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': ts,
      'webhook-signature': `v1,${sig}`,
    },
    body,
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  }).catch(() => undefined);
  redirect(back);
}
