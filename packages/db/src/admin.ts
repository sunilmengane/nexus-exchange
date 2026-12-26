// story: C2-01, C2-05 · G-SB-04 · 08 §9 · rule 11 · CLAUDE.md "Never do" · The only Supabase service
// (admin) client in the repo, for the few things only Supabase Auth's admin API can do: create, move,
// find and delete the tenant-scoped alias login of a new customer (C2-01, OQ-38, OQ-145: a sign-up's
// login waits under an alias of its own until both codes are verified), and set a person's new
// password after a verified reset (C2-05). Server-side only (apps/api; dependency-cruiser: only the
// API's wiring may import this file), with SUPABASE_SERVICE_ROLE_KEY from the API's environment;
// never in a browser, mobile, log or test fixture, and never sent anywhere but the project's own
// Auth server. Plain fetch, no SDK.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AuthAdminConfig {
  /** e.g. https://<project>.supabase.co (local: http://127.0.0.1:56421). */
  readonly supabaseUrl: string;
  readonly serviceRoleKey: string;
  /** Test seam. */
  readonly fetch?: typeof fetch;
}

export interface AuthAdmin {
  /** Creates a confirmed email/password login; the API proves the email itself (C2-01). */
  createUser(email: string, password: string): Promise<{ id: string }>;
  /** Moves a login to another email (confirmed); a taken email throws AuthAdminError(422). */
  updateUserEmail(id: string, email: string): Promise<void>;
  /** The id of the login with exactly this email, or null (to find an orphan, OQ-142). */
  findUserIdByEmail(email: string): Promise<string | null>;
  /** Deletes a login again (a sign-up whose database step failed). */
  deleteUser(id: string): Promise<void>;
  /** Sets the password of one Supabase user. Throws on any refusal (the password is never in it). */
  setPassword(authUserId: string, password: string): Promise<void>;
}

export class AuthAdminError extends Error {
  constructor(readonly status: number) {
    super(`Supabase Auth admin call failed with ${status}`);
    this.name = 'AuthAdminError';
  }
}

export function createAuthAdmin(config: AuthAdminConfig): AuthAdmin {
  if (!config.serviceRoleKey) throw new Error('createAuthAdmin needs the service role key');
  const send = config.fetch ?? fetch;
  const headers = {
    apikey: config.serviceRoleKey,
    authorization: `Bearer ${config.serviceRoleKey}`,
    'content-type': 'application/json',
  };
  /** A login's own URL; an id that is not a uuid never reaches the path (no path injection). */
  const userUrl = (id: string) => {
    if (!UUID.test(id)) throw new Error('auth admin: not a user id');
    return new URL(`/auth/v1/admin/users/${id}`, config.supabaseUrl);
  };
  return {
    async createUser(email, password) {
      const res = await send(new URL('/auth/v1/admin/users', config.supabaseUrl), {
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
      const res = await send(userUrl(id), {
        method: 'PUT',
        headers,
        body: JSON.stringify({ email, email_confirm: true }),
        signal: AbortSignal.timeout(10_000),
      });
      // GoTrue answers 422 (email_exists) for an email another login holds.
      if (!res.ok) throw new AuthAdminError(res.status);
    },
    async findUserIdByEmail(email) {
      const wanted = email.toLowerCase();
      // GoTrue filters the list by email; the exact match is checked here. A few pages at most:
      // the filter narrows it to the alias, which is unique.
      for (let page = 1; page <= 5; page += 1) {
        const url = new URL('/auth/v1/admin/users', config.supabaseUrl);
        url.searchParams.set('filter', wanted);
        url.searchParams.set('page', String(page));
        url.searchParams.set('per_page', '100');
        const res = await send(url, { headers, signal: AbortSignal.timeout(10_000) });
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
      const res = await send(userUrl(id), {
        method: 'DELETE',
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok && res.status !== 404) throw new AuthAdminError(res.status);
    },
    async setPassword(authUserId, password) {
      const res = await send(userUrl(authUserId), {
        method: 'PUT',
        headers,
        body: JSON.stringify({ password }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`auth admin: setting the password answered ${res.status}`);
    },
  };
}
