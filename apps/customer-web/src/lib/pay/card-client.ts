'use client';
// story: C8-02, C8-05 · Browser calls for Pay by card: the mock hosted fields' tokenisation, the
// transfer's pay step and removing a saved card. Problems keep the server's code (and retryAfter for
// CARD_TEMPORARILY_BLOCKED); the decline reason never reaches the browser (BR-PI-10).
import { z } from 'zod';

export class PayError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    readonly retryAfter: string | null = null,
    /** P1-03: set with STEP_UP_REQUIRED, the challenge to answer. */
    readonly challengeId: string | null = null,
  ) {
    super(code);
    this.name = 'PayError';
  }
}

async function problemOf(res: Response): Promise<PayError> {
  const body = (await res.json().catch(() => ({}))) as {
    code?: unknown;
    retryAfter?: unknown;
    challengeId?: unknown;
  };
  return new PayError(
    typeof body.code === 'string' ? body.code : 'UNKNOWN',
    res.status,
    typeof body.retryAfter === 'string' ? body.retryAfter : null,
    typeof body.challengeId === 'string' ? body.challengeId : null,
  );
}

export interface TypedCard {
  readonly pan: string;
  readonly expMonth: number;
  readonly expYear: number;
  readonly cvc: string;
  readonly cardholderName: string;
}

/** The mock acquirer's hosted fields (dev). A live acquirer's own script replaces this call. */
export async function tokeniseCard(card: TypedCard): Promise<string> {
  const res = await fetch('/api/cards/mock/token', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(card),
  });
  if (!res.ok) throw await problemOf(res);
  return z.object({ token: z.string() }).parse(await res.json()).token;
}

const outcomeSchema = z.object({
  status: z.enum(['CAPTURED', 'REQUIRES_ACTION', 'PROCESSING']),
  redirectUrl: z.string().url().optional(),
});
export type PayOutcome = z.infer<typeof outcomeSchema>;

export type CardChoice = { token: string; save: boolean } | { cardId: string };

export async function payByCard(
  transferId: string,
  card: CardChoice,
  returnUrl: string,
  idempotencyKey: string,
  /** The token from a completed step-up (OQ-72), on the repeat after STEP_UP_REQUIRED. */
  stepUpToken?: string,
): Promise<PayOutcome> {
  const res = await fetch(`/api/transfers/${encodeURIComponent(transferId)}/payment`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': idempotencyKey,
      ...(stepUpToken ? { 'x-step-up-token': stepUpToken } : {}),
    },
    body: JSON.stringify({ method: 'CARD', card, returnUrl }),
  });
  if (!res.ok) throw await problemOf(res);
  return outcomeSchema.parse(await res.json());
}

export async function removeCard(id: string): Promise<void> {
  const res = await fetch(`/api/cards/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) throw await problemOf(res);
}

/** "MM/YY" or "MM / YYYY" to month and four-digit year; null when not a real month. */
export function parseExpiry(text: string): { month: number; year: number } | null {
  const m = /^\s*(\d{1,2})\s*\/\s*(\d{2}|\d{4})\s*$/.exec(text);
  if (!m?.[1] || !m[2]) return null;
  const month = Number(m[1]);
  const year = m[2].length === 2 ? 2000 + Number(m[2]) : Number(m[2]);
  return month >= 1 && month <= 12 ? { month, year } : null;
}

const topUpOutcomeSchema = outcomeSchema.extend({ walletTxId: z.string().uuid() });

/** C9-02: adds `amountMinor` to the customer's `currency` wallet by card (🔐, same flow as payByCard). */
export async function topUpByCard(
  currency: string,
  amountMinor: string,
  card: CardChoice,
  returnUrl: string,
  idempotencyKey: string,
  stepUpToken?: string,
): Promise<PayOutcome> {
  const res = await fetch(`/api/wallets/${encodeURIComponent(currency)}/top-ups`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': idempotencyKey,
      ...(stepUpToken ? { 'x-step-up-token': stepUpToken } : {}),
    },
    body: JSON.stringify({ amount: { amountMinor, currency }, method: 'CARD', card, returnUrl }),
  });
  if (!res.ok) throw await problemOf(res);
  const { status, redirectUrl } = topUpOutcomeSchema.parse(await res.json());
  return redirectUrl ? { status, redirectUrl } : { status };
}

const walletPaySchema = z.object({
  status: z.enum(['PAID', 'SHORTFALL']),
  shortfall: z.object({ amountMinor: z.string(), currency: z.string() }).optional(),
});
export type WalletPayOutcome = z.infer<typeof walletPaySchema>;

/** C9-07 (M23): pays the transfer from the wallet (🔐); a shortfall comes back as SHORTFALL. */
export async function payFromWallet(
  transferId: string,
  idempotencyKey: string,
  stepUpToken?: string,
): Promise<WalletPayOutcome> {
  const res = await fetch('/api/wallet/pay', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': idempotencyKey,
      ...(stepUpToken ? { 'x-step-up-token': stepUpToken } : {}),
    },
    body: JSON.stringify({ transferId }),
  });
  if (!res.ok) throw await problemOf(res);
  return walletPaySchema.parse(await res.json());
}
