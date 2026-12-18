# ADR-023 — Claude merges its own PRs once CI is green

- Status: Accepted (6 Dec 2026)
- Decider: Sunil (repo admin)
- Amends: ADR-021 (row G-GH-03), 24 §1 G-GH-03 and §2 G-CC-03

## Context
Each Claude PR waited for the repo admin to merge it, and the admin became the bottleneck while
several modules are built in parallel threads. GitHub Free enforces no reviews or required checks
here anyway (ADR-021), so the merge step was the only human gate, and it was a click, not a review.

## Decision
A Claude Code session may squash-merge **a PR it opened itself** into `main` when all of these hold:
- every CI check on the PR's head commit has finished with success (none pending, skipped or failed);
- GitHub reports the PR mergeable with no conflicts;
- the PR template checklist is filled in.

A PR with the `needs-senior-review` label (code-owner paths: money, ledger, migrations, CI, these
rules) may be merged on the same terms; the session then tells the admin, naming the PR, so they
review it on `main` afterwards.

It merges through the GitHub API with `merge_method=squash` (so `main-guard.yml` still sees only
PR merge commits). Everything else in ADR-021 and 24 stays: no direct pushes to `main`, no force
push, no `v*` tags, no approving PRs, no deployments, no changes to branch protection. Claude never
merges a PR someone else opened. The admin reviews on `main` after the merge and can revert.

## Consequences
- Throughput no longer depends on the admin being online.
- Review moves after merge, so a bad change reaches `main` (not production: deployments stay CI and
  admin driven). Reverting is a normal PR.
- The `.claude/settings.json` deny-list keeps `gh pr merge*`; merges go through the REST API only
  after the checks above.
