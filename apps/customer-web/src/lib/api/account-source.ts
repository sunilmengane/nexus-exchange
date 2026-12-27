// story: C11-01, C9-01, C3-02, C3-04 · screens W01, W02 · 11 §3.2 GET /me/profile, /me/limits,
// /customer/wallets, /customer/kyc/tasks, POST /customer/kyc/upgrade-requests ·
// The signed-in customer's name, sending allowance and wallet balances. With NEXUS_API_URL set it is
// the real API, called from the server with their own access token; without it (local work without
// the API, unit tests) the sample mock.
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { getCustomerApi } from './customer-api';
import { callApi } from './recipients-source';
import {
  kycTaskSchema,
  limitsSchema,
  profileSchema,
  walletSchema,
  type KycTask,
  type Limits,
  type Profile,
  type Wallet,
} from './schemas';

async function read<T extends z.ZodType>(path: string, schema: T): Promise<z.output<T>> {
  const res = await callApi(path);
  // The API no longer accepts this session: sign in again (?ended stops the middleware sending the
  // still-signed-in browser straight back).
  if (res.status === 401) redirect('/login?ended=1');
  if (!res.ok) throw new Error(`${path} answered ${res.status}`);
  return schema.parse(await res.json());
}

export function getProfile(): Promise<Profile> {
  return process.env.NEXUS_API_URL
    ? read('/v1/me/profile', profileSchema)
    : getCustomerApi().getProfile();
}

export function getLimits(): Promise<Limits> {
  return process.env.NEXUS_API_URL
    ? read('/v1/me/limits', limitsSchema)
    : getCustomerApi().getLimits();
}

/** C3-04: what the customer is asked to send (none without the API: the sample has no tasks). */
export async function listKycTasks(): Promise<KycTask[]> {
  if (!process.env.NEXUS_API_URL) return [];
  return (await read('/v1/customer/kyc/tasks', z.object({ data: z.array(kycTaskSchema) }))).data;
}

/** C3-02: ask for the next tier. False when the API refuses (already asked, not verified). */
export async function requestLimitUpgrade(targetTier: 'T2' | 'T3'): Promise<boolean> {
  const res = await callApi('/v1/customer/kyc/upgrade-requests', {
    method: 'POST',
    body: { targetTier },
  });
  if (res.status === 401) redirect('/login?ended=1');
  return res.status === 201;
}

export async function listWallets(): Promise<Wallet[]> {
  if (!process.env.NEXUS_API_URL) return getCustomerApi().listWallets();
  return (await read('/v1/customer/wallets', z.object({ data: z.array(walletSchema) }))).data;
}
