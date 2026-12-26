// story: C2-01 review · OQ-148 · 08 §9 (BFF) · The headers every call from this site's server to the
// API carries: the hostname (the tenant), and the visitor's address in X-Client-IP with the shared
// secret (NEXUS_BFF_SECRET), so the API's per-IP limits count visitors, not this server. Without the
// secret no address is sent and the API uses its edge headers.
import { headers } from 'next/headers';
import { isIP } from 'node:net';

export async function bffHeaders(): Promise<Record<string, string>> {
  const incoming = await headers();
  const host = incoming.get('host');
  const ip = (
    incoming.get('x-real-ip') ??
    incoming.get('x-forwarded-for')?.split(',')[0] ??
    ''
  ).trim();
  const secret = process.env.NEXUS_BFF_SECRET;
  return {
    'Content-Type': 'application/json',
    ...(host ? { 'X-Tenant-Host': host } : {}),
    ...(secret && isIP(ip) ? { 'X-Client-IP': ip, 'X-BFF-Secret': secret } : {}),
  };
}
