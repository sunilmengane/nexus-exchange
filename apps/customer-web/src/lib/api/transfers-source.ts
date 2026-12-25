// story: C7-07, C11-01, C11-02 · screens W01, W02, W04, M15 · 11 §3.2 /customer/transfers, /{id},
// /{id}/cancel, /{id}/correction-recipients · Where the website creates, lists, opens and cancels transfers. With NEXUS_API_URL set it is the real API, called from the server
// with the signed-in customer's own access token and the browser's Idempotency-Key (rule 5).
// Without it (local work without the API, unit tests) the sample mock is used.
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { getCustomerApi } from './customer-api';
import type { CustomerApi } from './customer-api-contract';
import { callApi } from './recipients-source';
import {
  createdTransferSchema,
  customerTransferSchema,
  pageSchema,
  receiptSchema,
  transferDetailSchema,
  type CreatedTransfer,
  type CreateTransferRequest,
  type CustomerTransfer,
  type Page,
  type Receipt,
  type TransferDetail,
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

export async function listTransfers(
  params: Parameters<CustomerApi['listTransfers']>[0] = {},
): Promise<Page<CustomerTransfer>> {
  if (!process.env.NEXUS_API_URL) return getCustomerApi().listTransfers(params);
  const { limit, cursor, filter, q, createdFrom } = params;
  const query = new URLSearchParams();
  if (limit) query.set('limit', String(limit));
  if (cursor) query.set('cursor', cursor);
  if (filter) query.set('filter', filter);
  if (q) query.set('q', q);
  if (createdFrom) query.set('createdFrom', createdFrom.toISOString());
  const res = await callApi(`/v1/customer/transfers${query.size ? `?${query}` : ''}`);
  if (!res.ok) throw await refused(res);
  return pageSchema(customerTransferSchema).parse(await res.json());
}

/** null when there is no such transfer of this customer's. */
export async function getTransfer(id: string): Promise<TransferDetail | null> {
  if (!process.env.NEXUS_API_URL) return getCustomerApi().getTransfer(id);
  const res = await callApi(`/v1/customer/transfers/${encodeURIComponent(id)}`);
  if (res.status === 404) return null;
  // An expired session (the tracking page re-reads every 3 s): back to sign-in, like the other sources.
  if (res.status === 401) redirect('/login?ended=1');
  if (!res.ok) throw await refused(res);
  return transferDetailSchema.parse(await res.json());
}

/** C11-03: the receipt; null unless the transfer is this customer's and delivered (rule 12). */
export async function getReceipt(id: string): Promise<Receipt | null> {
  if (!process.env.NEXUS_API_URL) return getCustomerApi().getReceipt(id);
  const res = await callApi(`/v1/customer/transfers/${encodeURIComponent(id)}/receipt`);
  if (res.status === 404) return null;
  if (res.status === 401) redirect('/login?ended=1');
  if (!res.ok) throw await refused(res);
  return receiptSchema.parse(await res.json());
}

const correctionIdsSchema = z.object({ data: z.array(z.object({ id: z.uuid() })) });

/**
 * M20 (C11-04): the ids of the customer's recipients that can take this failed payout. null without
 * the API (the sample mock has no such rule; the screen then lists every recipient that can send).
 */
export async function correctionRecipientIds(id: string): Promise<string[] | null> {
  if (!process.env.NEXUS_API_URL) return null;
  const res = await callApi(
    `/v1/customer/transfers/${encodeURIComponent(id)}/correction-recipients`,
  );
  if (res.status === 401) redirect('/login?ended=1');
  if (!res.ok) throw await refused(res);
  return correctionIdsSchema.parse(await res.json()).data.map((r) => r.id);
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
