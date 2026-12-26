// story: C2-01 · 08 §9 (BFF) · The website's calls to the sign-up API. No sign-in yet, so the tenant
// comes from this site's hostname (X-Tenant-Host), as for log-in. Server only: the browser never talks
// to the API directly. The visitor's address goes with the shared secret (OQ-148, ../bff).
import { bffHeaders } from '../bff';

export interface ApiAnswer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

async function call(
  path: string,
  init: { method: 'GET' | 'POST'; body?: unknown },
): Promise<ApiAnswer> {
  const api = process.env.NEXUS_API_URL;
  const headers = await bffHeaders();
  if (!api || !headers['X-Tenant-Host']) return { status: 503, body: {} };
  try {
    const res = await fetch(new URL(path, api), {
      method: init.method,
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    let body: Record<string, unknown> = {};
    try {
      body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      // Not JSON: the status says enough.
    }
    return { status: res.status, body };
  } catch {
    return { status: 503, body: {} };
  }
}

export const apiGet = (path: string) => call(path, { method: 'GET' });
export const apiPost = (path: string, body: unknown) => call(path, { method: 'POST', body });

export interface SignupOptions {
  readonly sendingCountries: string[];
  /** security.pwd (OQ-155). */
  readonly passwordMinLength: number;
  /** security.otp_resend_seconds (OQ-155). */
  readonly resendSeconds: number;
  readonly terms: { id: string; version: number; bodyMd: string };
  readonly privacy: { id: string; version: number; bodyMd: string };
}

/** GET /v1/public/signup-options, or null when sign-up is not available here. */
export async function signupOptions(): Promise<SignupOptions | null> {
  const res = await apiGet('/v1/public/signup-options');
  return res.status === 200 ? (res.body as unknown as SignupOptions) : null;
}
