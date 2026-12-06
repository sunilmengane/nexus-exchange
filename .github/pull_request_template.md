Story / spec: C7-03 · BR-FX-01 · EC-QT-04 (title must start with the story id)          Screens: M11, W02

What changed and why (2–5 lines):

Risk: [ ] touches money  [ ] touches auth/permissions  [ ] migration  [ ] new dependency  [ ] new setting

Checklist:
- [ ] tests (unit/integration/EC ids)
- [ ] RLS + isolation test for new tenant tables/endpoints
- [ ] OpenAPI regenerated
- [ ] permissions + audit events
- [ ] i18n keys
- [ ] a11y
- [ ] feature flag / setting registered
- [ ] migration is expand/contract and backward compatible
- [ ] docs/specs updated if behaviour changed

Before merge (GitHub Free, ADR-021: nothing below is enforced by GitHub):
- [ ] all CI checks green
- [ ] `needs-senior-review` label: senior review done, label absent, or Claude's own PR merged under ADR-023 and flagged for review on `main`

Claude review addressed: [ ] yes
