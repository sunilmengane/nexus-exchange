# 33 — Claude Code Session Playbook

> New in v2.0 planning (27 Nov 2026). Ready-to-use prompts and the working loop for engineers driving Claude Code. Rules come from CLAUDE.md and [24 §2](24-guardrails.md); this file is the practical "how".

## 1. The loop (every task)
1. **Pick** one task from the sprint board (a story or a `T<n>` from [29](29-task-breakdown.md)) that meets DoR ([31](31-definition-of-ready-and-done.md)).
2. **Branch**: `git switch -c feat/<ID>-short-name` from fresh `main`.
3. **Prompt** with the template below: story id, spec files, screen, done criteria.
4. **Plan first**: ask Claude Code for a plan (files, migrations, tests) and approve it before code. Reject plans that touch other modules' tables, add dependencies, or invent values.
5. **Build** test-first where the logic is in `packages/core`.
6. **Run locally**: `pnpm lint && pnpm typecheck && pnpm test && pnpm test:db`.
7. **Open the PR** with the template filled; run Claude review on the diff (`/code-review` or the GitHub Action); fix findings.
8. **Human review**, CODEOWNER review where needed; merge; check staging; move the card.

## 2. Prompt templates
**Scaffold (W1, first session)**
> Read CLAUDE.md, docs/specs/README.md, 00 §7, 08, 09 §0, 15, 24, 29 §2 and 32. Scaffold the monorepo per 08 §3 with the scripts in CLAUDE.md. Do not create any Supabase or Vercel resources and do not use any credentials. Propose the plan first; then implement only P19-01-T1 in this branch.

**Story slice**
> Story `<ID>` (in docs/specs/<file>). Rules: `<BR ids>`. Edge cases: `<EC ids>`. Screen: `<code>` (docs/mockups/<file>.html, and 23 §0). Settings used: `<keys from 25>`.
> Implement task `<T-n>` only: <one line>. Follow CLAUDE.md. Write tests named with the EC ids. Regenerate OpenAPI and DB types. Show me the plan first, then the diff summary, then the test results. Stop and ask if any spec is ambiguous.

**Migration**
> Create a migration with `supabase migration new <name>` for `<tables>` (09 §<n>). Every tenant table uses `app.enable_tenant_rls()`. Add pgTAP tests for RLS coverage and tenant A/B isolation in `supabase/tests`. Expand/contract only: nothing that breaks the running app version.

**Money logic**
> Implement `<rule>` in `packages/core` using decimal.js and minor units only. Reproduce the golden example from <spec ref> as a test before writing the code. No floats, no JS number for money.

**Connector adapter**
> Add `<provider>` adapter for port `<Port>` (12). Mock adapter first with scenarios <list>; real adapter behind `CONNECTOR_MODE`; deterministic idempotency reference; webhook signature verification; contract test using recorded fixtures. No provider SDK imports outside the adapter folder.

**UI screen**
> Build screen `<code>` for story `<ID>` matching the mockup (behaviour, copy, states). Use packages/ui components and design tokens only, i18n keys only, buttons from the API `actions` array, WCAG 2.2 AA. Include loading, empty, error and permission-denied states. Add a Playwright test for the main path.

**Fixing a review finding**
> Review comment: "<quote>". Fix only this, add a regression test, and keep the diff minimal.

## 3. What to reject in review (common Claude Code failure modes)
- Money as `number`, `parseFloat`, or `toFixed` anywhere in money paths.
- `UPDATE … SET status` outside the state machine; a missing outbox event.
- A tenant table without RLS, or a query that uses the platform pool in a tenant module.
- Retrying a payout call after a timeout without checking the provider first (07 §0).
- Hard-coded limits, fees, timeouts, retention or regulated copy.
- New dependencies not discussed; edits to generated files; disabled or skipped tests.
- Logging request bodies, emails, phone numbers, account numbers or tokens.
- Mock adapters reachable in production code paths.
- Large PRs mixing refactors with features.

## 4. Session hygiene
- One task per session; start a fresh session for the next task so context stays small.
- Give file paths, not whole files; let Claude Code read the specs itself.
- When Claude Code proposes changing a spec, the change goes in the same PR and needs BA review.
- Never paste secrets, real customer data or production logs into a session.
