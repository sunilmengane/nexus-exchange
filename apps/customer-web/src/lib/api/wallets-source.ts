// story: C9-01 · screens W01, W02, W05 · The customer's wallets through the API (GET
// /v1/customer/wallets), called from the server with the signed-in customer's own token: RLS shows
// them only their own wallets. Without NEXUS_API_URL (local work without the API, unit tests) the
// sample mock is used. A brand with wallets switched off (modules.wallet: 503 MODULE_DISABLED or
// 403 FEATURE_NOT_ENABLED) reads as no wallets, so pages simply leave the wallet out.
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { getCustomerApi } from './customer-api';
import { callApi } from './recipients-source';
import { walletSchema, type Wallet } from './schemas';

const listSchema = z.object({ data: z.array(walletSchema) });

async function fromApi(): Promise<Wallet[]> {
  const res = await callApi('/v1/customer/wallets');
  if (res.status === 401) redirect('/login');
  if (res.status === 403 || res.status === 503) return [];
  if (!res.ok) throw new Error(`API /v1/customer/wallets answered ${res.status}`);
  return listSchema.parse(await res.json()).data;
}

export function listWallets(): Promise<Wallet[]> {
  return process.env.NEXUS_API_URL ? fromApi() : getCustomerApi().listWallets();
}
