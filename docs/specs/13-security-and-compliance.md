# 13 — Security, Privacy and Regulatory Compliance (technical controls)

> Regulatory statements are working understanding, not legal advice; the Client's compliance adviser confirms them.

## 1. Standards & targets
- OWASP **ASVS Level 2** for all apps; OWASP MASVS L1 + R for mobile.
- **PCI DSS SAQ A** (card data only in acquirer hosted fields; our pages never touch PAN).
- UK GDPR + DPA 2018; Nigeria **NDPA 2023**; PECR for marketing.
- FCA expectations (operational resilience, outsourcing, safeguarding records), SCA RTS.
- Independent **penetration test** before Prod go-live (Client-paid) and after major releases.

## 2. Identity & access
- Supabase Auth (08 §9): customers with tenant-scoped alias identities, staff with real email. Password ≥ 12 (S14 `security.pwd`) + breached-password check, CAPTCHA after 3 failures and 15-min lock after 5 (M04), TOTP and phone MFA, passkeys when supported, SMS OTP via Send SMS hook. Custom Access Token hook adds tenant and role claims; the API re-checks staff status and permissions from DB on every request (claims are hints, DB is truth).
- Staff: MFA mandatory (AAL2), IP allow-list for `admin.` (Vercel Firewall), session idle 15 min (S14 `sessstaff`). Customers: app idle lock 5 min, web 15 min (CF-25).
- RBAC + scope checks in API guards; DB RLS for tenant isolation; separate DB roles: `app_user` (RLS enforced), `app_platform` (BYPASSRLS, only platform modules), `app_readonly_reporting`, `app_sar` (SAR tables only), `migrator`.
- Service-to-service: worker endpoints `/internal/jobs/*` accept only a signed short-lived job token (HMAC, `JOB_TOKEN_SECRET`) or Vercel `CRON_SECRET`; Supabase service role key only in `apps/api` server env (G-SB-04); Anthropic, provider and KMS access only from the API.
- Break-glass: time-boxed elevated role with approval and full logging.

## 3. Strong Customer Authentication (G-04)
SCA (two of: knowledge/possession/inherence) required for: login (new device), initiating a transfer, wallet spend/withdraw/convert, adding/editing recipients, changing email/phone/password/MFA, approving business transfers. **Dynamic linking**: step-up token bound to `{action, amount, currency, payee hash}`; any change invalidates it. Mobile: biometric-unlocked device key (Secure Enclave/Keystore) signs a server nonce = possession + inherence. Open Banking payments: bank performs SCA for the debit; our step-up still applies to transfer creation for new payees.

## 4. Data protection
| Data class | Examples | Protection |
|-----------|----------|-----------|
| Restricted PII | ID numbers, document numbers, DOB, account numbers, payer/payee snapshots | App-level envelope encryption (ADR-016, AES-256-GCM, per-tenant data keys), HMAC hash for search, masked display, access logged |
| Documents/images | ID, selfies, KYB docs | Supabase Storage private bucket + app-level encryption with per-tenant data key, signed URLs (60 s) after permission + reason check, watermark viewer, access log; Finance role cannot open identity documents (BR-DOC-05) |
| PII | name, email, phone, address | Supabase encryption at rest, TLS 1.2+, masked in logs and in chat/assistant input (26 §4) |
| Secrets | provider keys, signing keys | Connector keys in Supabase Vault (write-only from S15, 24 h rotation overlap); platform secrets in Vercel Sensitive env vars; never logged |
| Card data | — | Not stored (tokens only) |
- Logs: pino redaction paths for PII keys; no request bodies logged for sensitive routes; OpenTelemetry attribute allow-list.
- Backups: Supabase daily + PITR (prod) + nightly encrypted off-platform dump to Client-owned UK storage (15 §8).
- Data residency: Supabase London (eu-west-2) for all data; Vercel functions in `lhr1`; no personal data in edge caches; sub-processors (Vercel, Supabase, Sentry, log store, Anthropic, providers) listed in the privacy notice with transfer safeguards (OQ-23).

## 5. Application security controls
- Input validation via zod from OpenAPI; output encoding; CSP (strict, nonce-based) on web; HSTS; `X-Frame-Options DENY` (except OB return pages as required); SameSite=strict cookies for console BFF sessions; CSRF protection on cookie-based flows.
- Rate limiting (Vercel Firewall + Postgres buckets) + Vercel Firewall managed rules / bot protection + geo rules [CONFIG].
- File uploads: type sniffing, size limits, malware scan, re-encode images, no SVG uploads except tenant logos (sanitised with DOMPurify server-side).
- Dependency scanning (Dependabot + `pnpm audit` + dependency-review), SAST (CodeQL), secrets scanning (GitHub push protection + gitleaks), Supabase security advisors — failing on high/critical (24 §1, §4).
- Webhook endpoints: signature verification mandatory; replay window ≤ 5 min where timestamped.
- SSRF protection: outbound HTTP only through the connector HTTP client with a host allow-list per connector; static-IP egress proxy for providers that need it (ADR-015).
- Mobile: certificate pinning (with backup pins), secure storage for tokens, jailbreak/root detection, obfuscation (Hermes bytecode), FLAG_SECURE on sensitive screens, no PII in push payloads.

## 6. Audit & tamper evidence
- Every write and sensitive read (PII reveal, document view, export, impersonation, config change, permission change) → `audit_event`.
- Hash chain per day; daily root hash written to an off-platform write-once store (e.g. object storage with object lock in the Client's UK account) and to the audit export; verification job + UI indicator (T12-02).
- Audit records are append-only (DB grants) and exportable for regulators.

## 7. Privacy operations
- Lawful bases documented: contract (service), legal obligation (AML/KYC retention), legitimate interests (fraud prevention), consent (marketing).
- DSAR export (JSON + PDFs) within 1 month (job assembles from all modules).
- Erasure → restriction during AML retention (BR-DR-02); full deletion after retention by purge job (crypto-shredding of per-customer data keys where feasible).
- NDPA: Nigerian data subjects (recipients, NG customers) — cross-border transfer basis documented (G-17); NDPC registration/audit obligations for the Client (OQ-22).
- Cookie consent with granular categories; analytics only after consent (web).
- Privacy notices per tenant (template with controller/processor roles — Client as controller? tenant as joint controller? → OQ-23).

## 8. AML/CTF technical controls (summary)
Screening at all points (BR-AML-02), rules engine (BR-AML-06), risk scoring, cases, SAR workflow restricted to MLRO with separate DB role, tipping-off safe messaging, cross-tenant identity linking, record retention ≥ 5 years, payer/payee information on every transfer (BR-PI-06), sanctions list updates within 24 h (provider-managed; OpenSanctions sync daily if used).

## 9. Fraud controls
Device fingerprinting, velocity rules, new-payee cooling-off, anti-ATO window after security changes, scam warnings at review, name-check before payout, payer-name match on pay-in, card BIN/3DS, chargeback monitoring per tenant (threshold alerts).

## 10. Operational resilience
- Important business services identified: Send money, Customer onboarding, Payout delivery, Safeguarding reconciliation.
- Impact tolerances [CONFIG, Client]: e.g. Send money max 4 h disruption.
- Runbooks per incident type (provider outage, prefund exhaustion, ledger invariant failure, data breach, DDoS).
- Data breach process: detection → triage within 1 h → ICO notification within 72 h if required → NDPC within 72 h → customer notice.

## 11. Compliance checklist mapped to features
| Obligation | Feature |
|-----------|---------|
| Agent disclosure | BR-TN-07, footers, receipts, T&Cs |
| Pre-contract info & receipts | BR-TX-01/02 |
| SCA | §3 |
| Payer/payee info (FTR) | BR-PI-06, transfer_party_snapshot |
| Safeguarding records/recon (CASS 15) | 10 §7, S10-02, S11-01 |
| Complaints (DISP) | BR-CP-*, T10-02, S11-03 |
| Consumer Duty | transparent pricing, vulnerable flag, outcomes reporting (18 §3) |
| Record keeping 5y | BR-DR-01 |
| Sanctions (UK list etc.) | BR-AML-01 |
| SAR / DAML | S9-03 |
| GDPR/NDPA rights | §7, C13-07 |
| PECR | C13-05, C14-04 |
| Accessibility | 16 |
| PCI DSS | SAQ A design |
