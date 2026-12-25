'use client';
// story: C7-07 · Browser client for the app's transfer routes. Problems (RFC 7807, 11 §4) become
// TransferRequestError with the server's code; successes are parsed through the wire schemas.
import {
  createdTransferSchema,
  customerTransferSchema,
  type CreatedTransfer,
  type CreateTransferRequest,
  type CustomerTransfer,
} from '../api/schemas';
import { z } from 'zod';

export class TransferRequestError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
    this.name = 'TransferRequestError';
  }
}

async function readProblem(response: Response): Promise<TransferRequestError> {
  try {
    const body = (await response.json()) as { code?: unknown };
    return new TransferRequestError(
      typeof body.code === 'string' ? body.code : 'UNKNOWN',
      response.status,
    );
  } catch {
    return new TransferRequestError('UNKNOWN', response.status);
  }
}

export async function postTransfer(
  input: CreateTransferRequest,
  idempotencyKey: string,
): Promise<CreatedTransfer> {
  const response = await fetch('/api/transfers', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw await readProblem(response);
  return createdTransferSchema.parse(await response.json());
}

export async function postCancel(id: string): Promise<CustomerTransfer> {
  const response = await fetch(`/api/transfers/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
  });
  if (!response.ok) throw await readProblem(response);
  return customerTransferSchema.parse(await response.json());
}

/**
 * Rule 5: one Idempotency-Key per distinct request. Retrying the same body (e.g. after a network
 * error) reuses the key, so the server replays instead of creating a second transfer.
 */
export function idempotencyKeyFor(
  memo: { current: { body: string; key: string } | null },
  input: CreateTransferRequest,
): string {
  const body = JSON.stringify(input);
  if (memo.current?.body !== body) memo.current = { body, key: crypto.randomUUID() };
  return memo.current.key;
}

/** BR-TR-12: the rate fell again after the offer; these are the fresh figures (no reasons). */
export class RequoteChangedError extends TransferRequestError {
  constructor(
    readonly newReceiveMinor: bigint,
    readonly newReceiveCurrency: string,
    readonly newRate: string,
  ) {
    super('REQUOTE_CHANGED', 409);
  }
}

const requoteChangedSchema = z.object({
  newReceiveMinor: z.string().regex(/^\d+$/),
  newReceiveCurrency: z.string().length(3),
  newRate: z.string().regex(/^\d+(\.\d+)?$/),
});

/**
 * C11-04: the customer's answer to a new rate. One key per click, kept for a retry of that click.
 * Accepting sends the amount that was shown (`expectedReceiveMinor`).
 */
export async function postRequoteAnswer(
  id: string,
  choice: 'accept' | 'refund',
  idempotencyKey: string,
  expectedReceiveMinor?: bigint,
): Promise<void> {
  const response = await fetch(`/api/transfers/${encodeURIComponent(id)}/requote/${choice}`, {
    method: 'POST',
    headers: {
      'idempotency-key': idempotencyKey,
      ...(choice === 'accept' ? { 'content-type': 'application/json' } : {}),
    },
    ...(choice === 'accept' && expectedReceiveMinor !== undefined
      ? { body: JSON.stringify({ expectedReceiveMinor: expectedReceiveMinor.toString() }) }
      : {}),
  });
  if (response.ok) return;
  const copy = response.clone();
  const error = await readProblem(response);
  if (error.code === 'REQUOTE_CHANGED') {
    const fresh = requoteChangedSchema.safeParse(await copy.json().catch(() => null));
    if (fresh.success) {
      throw new RequoteChangedError(
        BigInt(fresh.data.newReceiveMinor),
        fresh.data.newReceiveCurrency,
        fresh.data.newRate,
      );
    }
  }
  throw error;
}

/** C11-04, M20: what to do with a payout that failed or came back. One key per click. */
export async function postFailureChoice(
  id: string,
  choice: 'REFUND' | 'CORRECT_RECIPIENT',
  idempotencyKey: string,
  recipientId?: string,
): Promise<void> {
  const response = await fetch(`/api/transfers/${encodeURIComponent(id)}/refund-choice`, {
    method: 'POST',
    headers: { 'idempotency-key': idempotencyKey, 'content-type': 'application/json' },
    body: JSON.stringify({ choice, ...(recipientId ? { recipientId } : {}) }),
  });
  if (response.ok) return;
  throw await readProblem(response);
}
