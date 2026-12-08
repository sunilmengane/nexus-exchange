// story: C7-07 · screen W02 · 11 §3.2 POST /customer/transfers, /{id}/cancel · Where Send money
// creates and cancels transfers. With NEXUS_API_URL set it is the real API, called from the server
// with the signed-in customer's own access token and the browser's Idempotency-Key (rule 5).
// Without it (local work without the API, unit tests) the sample mock is used.
import { getCustomerApi } from './customer-api';
import { callApi } from './recipients-source';
import {
  createdTransferSchema,
  customerTransferSchema,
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
