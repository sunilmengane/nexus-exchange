// story: C2-01 · G-SB-04 · 08 §9 · rule 11 · The only place that uses the Supabase service role key
// (dependency-cruiser: only the API's entry point may import this file). It reaches the Auth admin
// API to create and delete the tenant-scoped alias login of a new customer (OQ-38). The key is read
// by the API's entry point from its server environment and never logged, returned or sent anywhere
// but the project's own Auth server.

export interface AuthAdmin {
  /** Creates a confirmed email/password login; the API proves the email itself (C2-01). */
  createUser(email: string, password: string): Promise<{ id: string }>;
  /** Deletes a login again (a sign-up whose database step failed). */
  deleteUser(id: string): Promise<void>;
}

export class AuthAdminError extends Error {
  constructor(readonly status: number) {
    super(`Supabase Auth admin call failed with ${status}`);
    this.name = 'AuthAdminError';
  }
}

export function supabaseAuthAdmin(supabaseUrl: string, serviceRoleKey: string): AuthAdmin {
  if (!serviceRoleKey) throw new Error('supabaseAuthAdmin needs the service role key');
  const headers = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    'Content-Type': 'application/json',
  };
  return {
    async createUser(email, password) {
      const res = await fetch(new URL('/auth/v1/admin/users', supabaseUrl), {
        method: 'POST',
        headers,
        body: JSON.stringify({ email, password, email_confirm: true }),
        signal: AbortSignal.timeout(10_000),
      });
      // The response body is not read on failure: it can echo the email.
      if (!res.ok) throw new AuthAdminError(res.status);
      const body = (await res.json()) as { id?: unknown };
      if (typeof body.id !== 'string') throw new AuthAdminError(502);
      return { id: body.id };
    },
    async deleteUser(id) {
      const res = await fetch(
        new URL(`/auth/v1/admin/users/${encodeURIComponent(id)}`, supabaseUrl),
        {
          method: 'DELETE',
          headers,
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!res.ok && res.status !== 404) throw new AuthAdminError(res.status);
    },
  };
}
