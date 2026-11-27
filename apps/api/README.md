# apps/api

Hono API (08 §3–4, 11) for Vercel Node functions (region lhr1).

- `src/app.ts`: the app factory: request context, routes, RFC 7807 errors (11 §4).
- `src/http/`: request context (`X-Request-Id`), problem responses, routes (`/health`, `/health/deep`).
- `src/index.ts`: Vercel entry. `src/server.ts`: local server, `pnpm dev` on http://localhost:3002.
- `scripts/generate-contract.ts`: `pnpm api:generate` writes `packages/api-contract/openapi.json`.

Still to come with their stories: `withTenant()` and the database health check (P22-02),
idempotency (P19-03), audit (P16-01), `src/worker` job handlers (P22-03), `src/modules/*`.
