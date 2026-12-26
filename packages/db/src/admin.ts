// story: C2-05 · G-SB-04 · CLAUDE.md "Never do" · The only Supabase service (admin) client in the
// repo, for the few things only Supabase Auth's admin API can do; today: set a person's new password
// after a verified reset. Server-side only (apps/api), with SUPABASE_SERVICE_ROLE_KEY from the API's
// environment; never in a browser, mobile, log or test fixture. Plain fetch, no SDK.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AuthAdminConfig {
  /** e.g. https://<project>.supabase.co (local: http://127.0.0.1:56421). */
  readonly supabaseUrl: string;
  readonly serviceRoleKey: string;
  /** Test seam. */
  readonly fetch?: typeof fetch;
}

export interface AuthAdmin {
  /** Sets the password of one Supabase user. Throws on any refusal (the password is never in it). */
  setPassword(authUserId: string, password: string): Promise<void>;
}

export function createAuthAdmin(config: AuthAdminConfig): AuthAdmin {
  const send = config.fetch ?? fetch;
  return {
    async setPassword(authUserId, password) {
      if (!UUID.test(authUserId)) throw new Error('auth admin: not a user id');
      const res = await send(new URL(`/auth/v1/admin/users/${authUserId}`, config.supabaseUrl), {
        method: 'PUT',
        headers: {
          apikey: config.serviceRoleKey,
          authorization: `Bearer ${config.serviceRoleKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ password }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`auth admin: setting the password answered ${res.status}`);
    },
  };
}
