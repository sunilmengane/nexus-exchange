# Nexus Exchange

Multi-tenant, white-label cross-border remittance platform (UK/EU to Africa, Nigeria first).
Stack: GitHub + Vercel + Supabase (London), with staging and production.

> Status: **repository skeleton only.** No application code yet. Next step is the W1 scaffold
> (docs/specs/32-repo-and-environment-setup.md, SET-09 onwards).

## Start here
- [`CLAUDE.md`](CLAUDE.md): rules for Claude Code and engineers (read first).
- [`docs/specs/README.md`](docs/specs/README.md): the specification pack and reading order.
- [`docs/specs/32-repo-and-environment-setup.md`](docs/specs/32-repo-and-environment-setup.md): set-up runbook (SET-01 to SET-41).
- [`docs/specs/24-guardrails.md`](docs/specs/24-guardrails.md): GitHub, Claude Code, Vercel and Supabase guardrails.

## Layout
```
apps/        api (Hono on Vercel) · customer-web (Next.js) · console (Next.js) · mobile (Expo)
packages/    core · db · api-contract · ui · ui-native · i18n · config · test-utils
supabase/    config.toml · migrations/ · seed.sql · tests/ (pgTAP)
docs/        specs/ · mockups/ · adr/ · runbooks/
.github/     workflows/ · CODEOWNERS · pull_request_template.md · dependabot.yml
.claude/     settings.json (deny list from 24 §2)
```

## Local development (target, once scaffolded)
Prerequisites: Node 22, pnpm 9, Docker, Supabase CLI, Vercel CLI (no production access), Expo CLI.

```
pnpm i
supabase start
cp .env.example .env.local   # local stack + mock connectors only
pnpm db:reset
pnpm dev
```

No staging or production secrets on laptops, ever (G-CC-04).

## Branches and releases
Feature branch (`feat/<storyId>-short-name`, e.g. `feat/C7-03-quote-lock`) → PR → `main` (= staging) → tag `vX.Y.Z` (= production). See 24 §1.
