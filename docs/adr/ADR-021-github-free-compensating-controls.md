# ADR-021 — GitHub Free private repo: compensating controls

- Status: Proposed (27 Nov 2026), story P19-01a
- Decider: Sunil (repo admin)
- Affects: 24 §1 (G-GH-02, 03, 05, 06, 07, 09, 10), 32 SET-11/12, 34 §8

## Context
The repo `sunilmengane/nexus-exchange` stays a **private repo on a personal GitHub Free account** for now. It is not in a Client-owned org, so G-GH-01 is also deferred to OQ-55. On this plan GitHub does not provide the following for private repos:
- rulesets or branch protection (the API returns 403);
- enforced CODEOWNERS review;
- secret-scanning push protection;
- CodeQL and dependency review;
- (to confirm at row 17) environment protection rules with required reviewers.

24 §1 relies on all of these as the "How it is enforced" column.

## Decision
Keep every guardrail and every check. Move enforcement to the layers we control. Treat anything that becomes advisory as a merge-discipline rule for the human who merges.

| Guardrail | Control on GitHub Free | Strength |
|---|---|---|
| G-GH-02/10 no push to `main`, no force push, no rewritten history | `.claude/settings.json` deny-list (Claude). Tracked `.githooks/pre-push`, which refuses any push to or deletion of `main` (force included) and any `v*` tag (humans, enabled with `git config core.hooksPath .githooks`, automated by a `prepare` script in P19-01-T1). `main-guard.yml` fails, and opens an issue, on any push to `main` whose commit is not the merge commit of a merged PR (so PRs are squash-merged only, as G-GH-02 already says) | Prevents (Claude), local prevention (humans, bypassable), detects |
| G-GH-03 human approval; Claude never approves or merges | Claude's deny-list blocks `gh pr merge`. CLAUDE.md rule. Only the repo admin merges. Amended by ADR-023: Claude may squash-merge its own PR once every check is green | Discipline |
| G-GH-05 required checks | CI runs on every PR (P19-01-T2). The PR template box "all CI checks green". Merge only when green | Discipline |
| G-GH-06 CODEOWNERS | `.github/CODEOWNERS` kept (ready for an upgrade). `owner-paths.yml` labels PRs `needs-senior-review`, lists the protected paths touched, and puts the label back if it is removed. It runs on `pull_request_target`, with no checkout of PR code, so Dependabot PRs work and the PR cannot edit the check | Advisory, visible |
| G-GH-07 protected `v*` tags | The pre-push hook refuses `v*` tags. Claude's deny-list blocks `git tag v*`. `release.yml` will re-check that the tag commit is on `main` | Local prevention + CI check |
| G-GH-09 push protection | gitleaks on every PR and push (`security.yml`, P19-01-T2). `.gitignore` covers `.env*` | Detects at PR time |
| SET-12 CodeQL, dependency review | `pnpm audit --audit-level=high` in CI. Dependabot alerts and security updates (free; the admin enables them) | Partial |
| G-GH-07 production approvals (2 approvers) | **No equivalent.** See below | Open: OQ-58 |

**Production secrets:** a repo-level Actions secret can be read by a workflow on any branch, so it gives no protection without environment protection rules. **No production secret is stored in GitHub** until OQ-58 is decided: either upgrade (GitHub Pro or a Team org), or run production deploys outside GitHub Actions under the two-person rule. Staging may use repo secrets. It holds fake data and mock connectors (G-CC-04).

## Consequences
- W1 exit checks 1, 3 and 4 (34 §8) are reworded to the controls above. Check 3 (production release with two approvals) waits for OQ-58.
- A human admin can bypass every local control. The `main-guard.yml` check and the audit trail of PRs make a bypass visible, not impossible.
- Revisit this ADR before any production secret exists, when a second engineer joins, or when the repo moves to the Client org (OQ-55). Upgrading reverts to 24 §1 as written, with no code changes: CODEOWNERS and the workflows stay.
