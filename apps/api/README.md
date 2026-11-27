# apps/api

Hono API (08 §3–4, 11) for Vercel Node functions (region lhr1).

- `src/app.ts`: the app factory: request context, routes, RFC 7807 errors (11 §4).
- `src/http/`: request context (`X-Request-Id`) and problem responses.
- `src/index.ts`: Vercel entry. `src/server.ts`: local server, `pnpm dev` on http://localhost:3002.

Still to come with their stories: health routes and the OpenAPI contract (P19-02, next PR),
`withTenant()` (P22-02), idempotency (P19-03), audit (P16-01), `src/worker` (P22-03), `src/modules/*`.
