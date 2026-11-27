# 14 — Multi-tenancy and White-label

## 1. Tenancy model
- **Platform** (Client) → **Tenants** (agents/brands) → **Customers**. The Client's own retail brand is the "house tenant".
- Customer belongs to exactly one tenant. Same human in two tenants = two customers linked through `person_identity` (platform-only table) for AML/limits.
- Provider contracts are the Client's (shared) at launch; connector routing supports per-tenant overrides later.

## 2. Isolation (ADR-003)
1. Every tenant-scoped table has `tenant_id NOT NULL`, RLS enabled and **forced** (`ALTER TABLE … FORCE ROW LEVEL SECURITY`).
2. Policy: `USING (tenant_id = current_setting('app.tenant_id', true)::uuid)` and same `WITH CHECK`.
3. API middleware opens a transaction per request and runs `select set_config('app.tenant_id', $1, true)` (and `app.actor_id`, `app.actor_type`) from the verified token/host (transaction-local, safe with the Supabase transaction pooler). Missing tenant on a tenant-scoped query → zero rows (fail closed).
4. Platform modules use a separate pool with role `app_platform`; code reviews + lint rule: `app_platform` pool may only be imported inside `modules/platform-*`, `ledger`, `reconciliation`, `reporting`, `compliance` (platform side).
5. Storage: path prefix per tenant in private buckets + RLS on `storage.objects` + per-tenant data key for app-level encryption (ADR-016); signed URLs generated only after RLS-checked metadata lookup.
5a. Realtime: private Broadcast channels named `tenant:{tenantId}:…`; RLS on `realtime.messages` checks the JWT `tenant_id` claim; payloads carry ids/status only.
5b. Supabase Data API is not exposed for app schemas, so the anon/authenticated keys cannot read tables directly (G-SB-05).
6. Caches keyed with tenant id. Search indices (if any) include tenant filter.
7. CI isolation suite (P2-06) is a merge blocker.
8. Optional future: dedicated database for a large tenant via connection routing by tenant (same schema).

## 3. Tenant resolution
| Surface | Resolution |
|---------|-----------|
| customer-web | `Host` → `tenant_domain.hostname` (sub-domain `{slug}.{platformDomain}` or verified custom domain). Cached 5 min. |
| mobile (shared app) | First launch: deep link/QR/invite token, tenant code, or email-domain lookup → tenant id stored in secure storage; `X-Tenant-Id` header must match token claim. Switching tenant = logout. |
| mobile (branded build) | Tenant id baked into build config (EAS profile). |
| console (tenant staff) | From token `tenant_id`; staff of several tenants pick at login. |
| console (platform) | `admin.{platformDomain}`, platform staff identities; tenant context only via explicit selection/impersonation. |
| API | Token claim is authoritative; host/header must match or 401. |

## 4. Configuration & feature flags
Resolution order: **platform default → plan entitlement → tenant setting (can only disable) → customer type constraints**.

| Flag | Default | Plan-gated |
|------|---------|-----------|
| `wallet.enabled` | per CF-03 | yes |
| `payin.card` | off until acquirer live | yes |
| `payin.openBanking` | on | no |
| `payin.bankTransfer` | off | no |
| `customers.business` | on | yes |
| `domain.custom` | off | yes |
| `mobile.whiteLabelApp` | off | yes |
| `pricing.tenantFeeAddon` | off | yes |
| `compliance.firstLine` | on (mode FIRST_LINE) | no (Client decides) |
| `tenant.showClientMargin` | off | no |
| `marketing.campaigns` | on | yes |
| `marketing.referrals` | off (Post) | yes |
| `corridor.NG-GB` | off | no |
| `region.EU` | off | no |
| `api.public` | off (Post) | yes |

## 5. White-label assets & theming
- Branding version (draft → published) with: brand name, logos (light/dark), favicon, colours (primary, secondary, accent, background, surface, text, success/warning/error derived), font (allowed list: Inter, Poppins, Roboto, Lato, Open Sans, Nunito), corner radius, email header/footer, app icon & splash (branded builds only).
- Contrast checker enforces AA on text/background pairs before publish (EC-TN-05).
- Theme delivered via `/public/tenant-config` → CSS variables (web) / theme provider (mobile). Design system components only use tokens — **no hard-coded colours**.
- Emails: MJML base layout with tenant tokens; SMS sender ID per tenant (alphanumeric where allowed; UK yes, NG requires registration → fallback numeric) [OQ-24].
- Legal footer composed from principal entity + tenant legal data (BR-TN-07) — not editable by tenant.
- Publishing purges CDN cache for that tenant's config & assets.

## 6. Super admin views of tenants
- All platform endpoints accept `tenantId` filters; aggregated metrics come from the reporting store.
- **Impersonation** (`POST /platform/tenants/{id}/impersonation-sessions`) issues a short-lived (30 min) token with `impersonated_by`, `read_only=true`; console shows red banner; every request logged with both identities; writes return `IMPERSONATION_READ_ONLY`.

## 7. Tenant onboarding automation
On `LIVE`: create tenant auth config (Send Email/SMS hook sender identity, redirect URLs); create ledger accounts (`TRANSFER_PAYABLE`, `DEFERRED_REVENUE`, `PAYOUT_PAYABLE`, `REFUND_PAYABLE`, `TENANT_COMMISSION_PAYABLE`, `TENANT_RECEIVABLE`, `PROMO_EXPENSE` per currency); create tenant data key + Storage prefix; sub-domain works through the wildcard domain on the Vercel web project (no per-tenant DNS); custom domain via Vercel Domains API when enabled (P2-05); seed help-centre & legal docs from templates; default notification templates; plan subscription and first invoice (setup fee).

## 8. Tenant offboarding (OQ-13)
Steps: freeze new business → wait for in-flight completion → customer communications (60 days notice [CONFIG]) → wallet balances: transfer to house tenant (with customer consent captured) or refund → final commission statement & invoice → data export package (customers, transfers, ledger extracts, documents index) to tenant if contract allows (personal data sharing basis!) → archive (data retained for AML period under Client control) → `CLOSED`.
