// story: C2-01 · G-SB-04 · 08 §9 · rule 11 · The only place that uses the Supabase service role key
// (dependency-cruiser: only the API's entry point may import this file). It reaches the Auth admin
// API to create, move, find and delete the tenant-scoped alias login of a new customer (OQ-38,
// OQ-145: a sign-up's login waits under an alias of its own until both codes are verified). The key is read
// by the API's entry point from its server environment and never logged, returned or sent anywhere
// but the project's own Auth server.

export interface AuthAdmin {
  /** Creates a confirmed email/password login; the API proves the email itself (C2-01). */
  createUser(email: string, password: string): Promise<{ id: string }>;
  /** Moves a login to another email (confirmed); a taken email throws AuthAdminError(422). */
  updateUserEmail(id: string, email: string): Promise<void>;
  /** The id of the login with exactly this email, or null (to find an orphan, OQ-142). */
  findUserIdByEmail(email: string): Promise<string | null>;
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
    async updateUserEmail(id, email) {
      const res = await fetch(
        new URL(`/auth/v1/admin/users/${encodeURIComponent(id)}`, supabaseUrl),
        {
          method: 'PUT',
          headers,
          body: JSON.stringify({ email, email_confirm: true }),
          signal: AbortSignal.timeout(10_000),
        },
      );
      // GoTrue answers 422 (email_exists) for an email another login holds.
      if (!res.ok) throw new AuthAdminError(res.status);
    },
    async findUserIdByEmail(email) {
      const wanted = email.toLowerCase();
      // GoTrue filters the list by email; the exact match is checked here. A few pages at most:
      // the filter narrows it to the alias, which is unique.
      for (let page = 1; page <= 5; page += 1) {
        const url = new URL('/auth/v1/admin/users', supabaseUrl);
        url.searchParams.set('filter', wanted);
        url.searchParams.set('page', String(page));
        url.searchParams.set('per_page', '100');
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
        if (!res.ok) throw new AuthAdminError(res.status);
        const body = (await res.json()) as { users?: { id?: unknown; email?: unknown }[] };
        const users = body.users ?? [];
        const hit = users.find(
          (u) => typeof u.email === 'string' && u.email.toLowerCase() === wanted,
        );
        if (hit && typeof hit.id === 'string') return hit.id;
        if (users.length < 100) return null;
      }
      return null;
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
