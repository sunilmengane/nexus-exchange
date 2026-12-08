// story: C7-07, C7-08 · screens W02, M15 · 11 §3.2 POST /customer/transfers, GET /{id}, /{id}/payment,
// /{id}/cancel · Where Send money
// creates and cancels transfers. With NEXUS_API_URL set it is the real API, called from the server
// with the signed-in customer's own access token and the browser's Idempotency-Key (rule 5).
// Without it (local work without the API, unit tests) the sample mock is used.
import { getCustomerApi } from './customer-api';
import { callApi } from './recipients-source';
import {
  banksSchema,
  createdTransferSchema,
  customerTransferSchema,
  paymentStartedSchema,
  type Bank,
  type PaymentStarted,
  type CreatedTransfer,
  type CreateTransferRequest,
  type CustomerTransfer,
} from './schemas';

/** The API refused the request (11 §4 problem); the route passes status and code on. */
export class TransferProblem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(`transfer refused: ${code}`);
    this.name = 'TransferProblem';
  }
}

async function refused(res: Response): Promise<TransferProblem> {
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const { code, limitWindow, remainingMinor } = body;
  return new TransferProblem(res.status, typeof code === 'string' ? code : 'UNAVAILABLE', {
    ...(limitWindow ? { limitWindow } : {}),
    ...(remainingMinor ? { remainingMinor } : {}),
  });
}

export async function createTransfer(
  input: CreateTransferRequest,
  idempotencyKey: string,
): Promise<CreatedTransfer> {
  if (!process.env.NEXUS_API_URL) return getCustomerApi().createTransfer(input, idempotencyKey);
  const res = await callApi('/v1/customer/transfers', {
    method: 'POST',
    body: input,
    idempotencyKey,
  });
  if (!res.ok) throw await refused(res);
  return createdTransferSchema.parse(await res.json());
}

export async function cancelTransfer(id: string): Promise<CustomerTransfer> {
  if (!process.env.NEXUS_API_URL) return getCustomerApi().cancelTransfer(id);
  const res = await callApi(`/v1/customer/transfers/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
  });
  if (!res.ok) throw await refused(res);
  return customerTransferSchema.parse(await res.json());
}

/** C7-08 · The banks the customer can pay from by bank (W02 bank picker). */
export async function listPayByBankBanks(country: string): Promise<Bank[]> {
  if (!process.env.NEXUS_API_URL) throw new TransferProblem(422, 'PAYMENT_METHOD_UNAVAILABLE');
  const res = await callApi(`/v1/customer/payments/banks?country=${encodeURIComponent(country)}`);
  if (!res.ok) throw await refused(res);
  return banksSchema.parse(await res.json()).banks;
}

/** C7-08 · Start paying by bank; the browser then goes to redirectUrl (the customer's bank). */
export async function startPayByBank(
  id: string,
  bankId: string,
  idempotencyKey: string,
): Promise<PaymentStarted> {
  if (!process.env.NEXUS_API_URL) throw new TransferProblem(422, 'PAYMENT_METHOD_UNAVAILABLE');
  const res = await callApi(`/v1/customer/transfers/${encodeURIComponent(id)}/payment`, {
    method: 'POST',
    body: { method: 'OPEN_BANKING', bankId },
    idempotencyKey,
  });
  if (!res.ok) throw await refused(res);
  return paymentStartedSchema.parse(await res.json());
}

/** M15 · One of the customer's transfers; null when it is not theirs or does not exist. */
export async function getTransfer(id: string): Promise<CustomerTransfer | null> {
  if (!process.env.NEXUS_API_URL) return null;
  const res = await callApi(`/v1/customer/transfers/${encodeURIComponent(id)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw await refused(res);
  return customerTransferSchema.parse(await res.json());
}
