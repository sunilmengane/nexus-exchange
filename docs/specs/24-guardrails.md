# 24 — Delivery Guardrails (GitHub · Claude Code · Vercel · Supabase · Release)

> New in v2.0. These are the rules that keep a Claude Code–driven build safe when it moves real money. Each guardrail has an id (`G-…`) so PR templates and audits can cite it. "Must" items are set up in **W1** before the first feature PR. Owner: OnPoint tech lead, unless stated.

## 1. GitHub (repository and branches)
| ID | Guardrail | How it is enforced |
|----|-----------|-------------------|
| G-GH-01 | Repo lives in the **Client-owned** GitHub org; OnPoint and Claude Code are members/apps, not owners | Org settings |
| G-GH-02 | `main` is protected: no direct pushes (admins included), no force-push, no deletion, linear history (squash merge) | Branch ruleset. On GitHub Free (private): ADR-021 (pre-push hook, `main-guard.yml`) |
| G-GH-03 | Every change is a PR with **≥ 1 human approval**; approval dismissed on new commits; the author cannot approve their own PR; Claude Code never approves; it merges only its own green PRs (ADR-023) | Ruleset: required reviews, dismiss stale, last-push approval. On GitHub Free (private): ADR-021 (deny-list; admin merges only) |
| G-GH-04 | **One branch per story**: `feat/<storyId>-short-name` (e.g. `feat/C7-03-quote-lock`), `fix/<storyId>-…`, `chore/<storyId>-…`, `hotfix/…`; PR title starts with the story id (`C7-03: …`). Not `NX-`, which is the transfer reference prefix (P4-05) | Ruleset branch name pattern + `pr-title.yml` |
| G-GH-05 | **Required checks**: `lint`, `typecheck`, `test-unit`, `test-db` (pgTAP incl. RLS isolation), `test-integration`, `test-isolation`, `api-contract`, `e2e-smoke`, `e2e-money` (when money paths change), `secret-scan` (gitleaks), `codeql`, `dependency-review` | Ruleset required status checks. On GitHub Free (private): ADR-021 (PR template box; merge only when green). `codeql`/`dependency-review` replaced by `pnpm audit` |
| G-GH-06 | **CODEOWNERS** require a named senior reviewer for: `apps/api/src/modules/{ledger,payments,transfers,fx,payouts,wallet,pricing,compliance}/**`, `apps/api/src/modules/identity/**`, `packages/core/money/**`, `packages/core/state-machines/**`, `packages/db/admin/**`, `supabase/migrations/**`, `supabase/config.toml`, `.github/**`, `vercel.json`, `CLAUDE.md`, `.claude/settings.json`, `.githooks/**`, `docs/specs/**` | `.github/CODEOWNERS` + "require code owner review". On GitHub Free (private): ADR-021 (`owner-paths.yml` label `needs-senior-review`) |
| G-GH-07 | Flow: feature branch → PR → `main` (= staging) → tag `vX.Y.Z` (= production). Tags are protected; only the release managers can create `v*` tags | Tag ruleset. On GitHub Free (private): ADR-021 (pre-push hook; production approvals open, OQ-58) |
| G-GH-08 | Dependabot (npm, GitHub Actions) weekly, grouped; security updates daily. New dependencies need a reason in the PR; packages with native code or install scripts need tech-lead approval | `dependabot.yml`, dependency-review action (deny GPL-3/AGPL, deny known-vulnerable). On GitHub Free (private): ADR-021 (`pnpm audit` + Dependabot alerts; licence review by hand) |
| G-GH-09 | Secret scanning + push protection on; gitleaks in CI; `.env*` in `.gitignore` except `.env.example` | Org security settings. On GitHub Free (private): ADR-021 (gitleaks in CI only; no push protection) |
| G-GH-10 | Signed commits not required (Claude Code commits through the app), but every commit is linked to a PR; history is never rewritten on `main` | Ruleset. On GitHub Free (private): ADR-021 (`main-guard.yml`) |
| G-GH-11 | PR template checklist (below) must be completed; unchecked boxes need a reason | Template + check |
| G-GH-12 | Small PRs: target < 400 changed lines excluding generated files; > 800 needs a split or a reason | `size-label.yml` (warning) |

**PR template** (summary; the file [`.github/pull_request_template.md`](../../.github/pull_request_template.md) is the source of truth):
```
Story / spec: C7-03 · BR-FX-01 · EC-QT-04 (title must start with the story id)          Screens: M11, W02
What changed and why (2–5 lines):
Risk: [ ] touches money  [ ] touches auth/permissions  [ ] migration  [ ] new dependency  [ ] new setting
Checklist: [ ] tests (unit/integration/EC ids) [ ] RLS + isolation test for new tenant tables/endpoints
[ ] OpenAPI regenerated  [ ] permissions + audit events  [ ] i18n keys  [ ] a11y  [ ] feature flag / setting registered
[ ] migration is expand/contract and backward compatible  [ ] docs/specs updated if behaviour changed
Before merge (GitHub Free, ADR-021): [ ] all CI checks green  [ ] needs-senior-review: senior review done, or label absent
Claude review addressed: [ ] yes
```

## 2. Claude Code
| ID | Guardrail |
|----|-----------|
| G-CC-01 | `CLAUDE.md` at repo root is the rulebook; changes to it need CODEOWNERS review. Specs live in `docs/specs/` and are cited in every PR |
| G-CC-02 | **One story (or one sub-task of a story) per session and per PR.** Start each session with: the story id, the spec files to read, and the definition of done |
| G-CC-03 | Claude Code works only on feature branches, opens PRs, merges only its own PRs once CI is green (ADR-023), and never tags, promotes, or edits branch protection |
| G-CC-04 | **No production credentials anywhere Claude Code runs.** Local `.env` uses the local Supabase stack and mock connectors; at most staging *read-only* keys when a task needs them. Production DB password, service role key and connector keys exist only in Vercel prod env, GitHub `production` environment and Supabase Vault |
| G-CC-05 | Claude Code must not run `supabase db push`, `supabase link` to prod, `vercel --prod`, `vercel env pull --environment=production`, or any command against production. Enforce with `.claude/settings.json` deny rules (below) and by not giving it the tokens |
| G-CC-06 | Schema changes only as new files in `supabase/migrations/` (generated with `supabase migration new`), never edited after merge; every new tenant table includes RLS + grants + a pgTAP isolation test in the same PR |
| G-CC-07 | Never invent business values: limits, fees, thresholds, retention, copy for regulated text come from [25](25-platform-settings-catalogue.md) / [06](06-business-rules.md) as config. If missing: add a `[PLACEHOLDER]` setting and a line in [21](21-open-questions.md) |
| G-CC-08 | **Claude reviews first, then a human.** Run Claude review on every PR (GitHub Action or `/code-review`); the human reviewer checks the Claude findings were handled. For CODEOWNERS paths the human review is line-by-line, not a skim |
| G-CC-09 | Tests are written with the code; edge-case tests are named with their EC id; a PR may not reduce coverage of `packages/core` or money modules below the NFR-14 floor (80% lines; target 90%) |
| G-CC-10 | Claude Code must stop and ask (comment in the PR, add an OQ) when specs conflict, a rule would be relaxed, a ledger template would change, or a dependency with native code is needed |
| G-CC-11 | No real personal data in prompts, fixtures, screenshots or seed files. Test data comes from factories (`packages/test-utils`) with obviously fake names (e.g. "Ada Testperson") |
| G-CC-12 | Generated code (OpenAPI client, DB types) is regenerated, not hand-edited; CI fails on drift |

**`.claude/settings.json` (commit to repo):**
```json
{
  "permissions": {
    "deny": [
      "Bash(supabase db push*)", "Bash(supabase link*)", "Bash(supabase db reset --linked*)",
      "Bash(vercel --prod*)", "Bash(vercel deploy --prod*)", "Bash(vercel promote*)", "Bash(vercel env pull*production*)",
      "Bash(git push --force*)", "Bash(git push origin main*)", "Bash(git tag v*)", "Bash(gh pr merge*)",
      "Read(./.env.production*)", "Read(./**/prod*.env)"
    ]
  }
}
```

## 3. Vercel
| ID | Guardrail |
|----|-----------|
| G-VC-01 | **Separate staging and production** (separate projects, or one project with a custom "staging" environment; decide in W1 ADR) with **separate env vars**; no variable is shared across environments by "All environments" |
| G-VC-02 | **Preview deployment per PR**, protected by Vercel Deployment Protection (team login or password); previews use mock connectors and the Supabase preview branch only |
| G-VC-03 | Production deploys only from tags via the release workflow; auto-deploy of production from Git is off ("Ignored Build Step" for non-tag refs on prod) |
| G-VC-04 | **Promote the tested build**: the commit (and ideally the deployment) released to prod is the one tested on staging. No "quick fix" builds straight to prod |
| G-VC-05 | **One-click rollback** (Instant Rollback) documented in RB-02 and rehearsed before go-live; rollback is allowed without approval, a forward fix is not |
| G-VC-06 | Function region `lhr1`; `maxDuration` set per route (API 30 s, jobs 300 s); `Cache-Control: private, no-store` on API responses |
| G-VC-07 | Vercel Firewall: managed rules on; rate limits on auth, quote, OTP and webhook paths; IP allow-list for `admin.` host; attack challenge mode runbook |
| G-VC-08 | Team: SSO/2FA required; production project roles limited to two named people; audit log reviewed monthly |
| G-VC-09 | Env vars marked **Sensitive** for secrets (not readable after save); rotate on staff change |
| G-VC-10 | Cron jobs (`vercel.json`) call only `/internal/jobs/*` with `CRON_SECRET`; jobs refuse calls without it |

## 4. Supabase
| ID | Guardrail |
|----|-----------|
| G-SB-01 | **Two projects** (`nexus-staging`, `nexus-prod`) in London; **never share keys** between them; preview branches hang off staging only |
| G-SB-02 | **Migrations only via CI**: local → PR (tested from scratch on a clean DB) → `main` applies to staging → release applies to prod. Dashboard schema edits in staging/prod are forbidden; a weekly CI job runs `supabase db diff` against both projects and fails on drift |
| G-SB-03 | **RLS on every table** in app schemas with `FORCE ROW LEVEL SECURITY`; a CI pgTAP test lists all tables and fails if any has RLS off or no policy. Every tenant table has an **isolation test** (tenant A cannot read/write tenant B, including via views and functions) |
| G-SB-04 | The **service role key is server-side only** (`apps/api` env), never `NEXT_PUBLIC_*`, never in mobile, never in logs. Lint rule bans importing the service client outside `packages/db/admin` |
| G-SB-05 | Data API (PostgREST) not exposed for app schemas; anon/authenticated roles have no grants on app schemas except Realtime authorisation and Storage policies |
| G-SB-06 | **Daily backups + PITR on prod**, plus nightly off-platform encrypted dump (15 §8); quarterly restore test |
| G-SB-07 | **Fake data only on staging and previews**; seed scripts generate obviously fake identities; prod data is never copied down. Any data fix in prod is a reviewed SQL script run by a release manager and logged |
| G-SB-08 | Database roles: `app_user` (RLS, used by API), `app_platform` (platform modules, BYPASSRLS limited to platform schemas), `app_migrator` (CI only), `app_readonly` (reporting, break-glass). No one uses `postgres` day to day |
| G-SB-09 | Network restrictions on direct DB connections; SSL enforced; MFA on all Supabase accounts; org SSO when on Team plan |
| G-SB-10 | Storage buckets private by default (only `branding-public` is public); RLS on `storage.objects` by tenant path; signed URLs ≤ 60 s for documents |
| G-SB-11 | Auth: email confirmation on, leaked-password protection on (if available on plan), MFA enforced for staff (AAL2 checked in API), redirect URL allow-list maintained by the API, JWT expiry 15 min (staff) / 5–15 min (customers, matching S14 sessions) with refresh rotation |
| G-SB-12 | Advisors: Supabase security and performance advisors must show zero "error" findings before each release |

## 5. Release and operations
| ID | Guardrail |
|----|-----------|
| G-OPS-01 | **Release checklist** (below) completed for every production tag |
| G-OPS-02 | **Release notes** generated from PR titles (story ids) and shared with the Client; customer-visible changes flagged |
| G-OPS-03 | **Weekly cadence** (Tuesday morning UK); no releases Friday afternoon or before a UK bank holiday; hotfix path separate |
| G-OPS-04 | **Feature flags** for anything not finished or not approved for launch (platform settings + tenant Features). Flags have an owner and a removal date |
| G-OPS-05 | **Sentry** on every app with release tracking; new error types after a release page the release manager |
| G-OPS-06 | **Replayable webhook logs**: every inbound provider event stored raw with signature result; S15 Activity can replay one event (two-person for money providers) |
| G-OPS-07 | **Uptime alerts** on public health endpoints and money-flow SLOs (queue age, webhook lag, payout unknown) to the on-call rota |
| G-OPS-08 | Money-movement kill switches: S14 `send` (two-person), per-corridor pause, per-provider switch-off (S15), maintenance mode; each with a runbook |
| G-OPS-09 | Incident process: severity, comms template, post-incident review within 5 business days; regulators/principal notified per 13 §10 |
| G-OPS-10 | Access reviews quarterly across GitHub, Vercel, Supabase, Anthropic, providers; leavers removed same day |

**Release checklist (`docs/runbooks/release-checklist.md`):**
1. Tag commit green on staging ≥ 24 h; no open S1/S2 bugs on it.
2. Migrations reviewed by CODEOWNER; backward compatible with the running version; PITR timestamp noted.
3. New settings/flags registered with defaults; launch-off features confirmed off in prod.
4. Release notes drafted; Client approver named for money-flow changes.
5. Supabase advisors clean; dependency audit clean (no high/critical).
6. Deploy → smoke tests → 30-minute watch (error rate, p95, queue age, payout success).
7. Rollback owner on hand; RB-02 link in the release ticket.

## 6. Set-up order (W1)
1. Client creates GitHub org, Vercel team, Supabase org, Anthropic org; invites OnPoint (G-GH-01).
2. Repo scaffold + CLAUDE.md + `.claude/settings.json` + CODEOWNERS + PR template + rulesets + Dependabot.
3. Supabase staging + prod projects, roles (G-SB-08), extensions, network restrictions; Branching on staging.
4. Vercel projects, env vars per environment, Deployment Protection, Firewall rules, cron.
5. CI workflows (§1 checks) green on an empty "hello" slice before feature work starts.
6. Sentry, log drain, uptime monitor, status page; on-call rota.
