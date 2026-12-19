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

/** C11-04: the customer's answer to a new rate. One key per click, kept for a retry of that click. */
export async function postRequoteAnswer(
  id: string,
  choice: 'accept' | 'refund',
  idempotencyKey: string,
): Promise<void> {
  const response = await fetch(`/api/transfers/${encodeURIComponent(id)}/requote/${choice}`, {
    method: 'POST',
    headers: { 'idempotency-key': idempotencyKey },
  });
  if (!response.ok) throw await readProblem(response);
}
