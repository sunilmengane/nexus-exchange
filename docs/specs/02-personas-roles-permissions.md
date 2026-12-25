# 02 — Personas, Roles and Permissions

## 1. Actor hierarchy

```
Platform (Client / super admin)          scope = PLATFORM
 └── Tenant (brand, agent)               scope = TENANT(tenant_id)
      └── Customer account               scope = CUSTOMER(customer_id)
           ├── Individual customer (1 user)
           └── Business customer (n users: owner, admin, maker, approver, viewer)
System actors: scheduler, connector webhooks, OnPoint support engineer (break-glass only)
```

The Client also operates **its own direct brand as a tenant** ("house tenant", flag `tenant.is_house = true`), so it uses the same customer and tenant flows.

## 2. Personas

| Persona | Goals | Pain points | Key surfaces |
|---------|-------|-------------|--------------|
| **Ada, individual sender** (UK resident, Nigerian diaspora, 32) | Send £200–£1,000 monthly to family, see exact naira, fast | Hidden fees, failed transfers to wrong accounts, repeated KYC | Mobile app, customer web |
| **Tunde, SME owner** (UK import business) | Pay Nigerian suppliers £5k–£50k, control who approves, statements for accountant | Approval workflows, documentation, limits | Customer web (business) |
| **Grace, tenant admin** (owner of "SwiftSend" brand) | Grow customers, set margin, see revenue/commission | Wants own brand, simple ops | Tenant console |
| **Musa, tenant compliance officer** | Clear KYC queue, review holds quickly | Too many false positives | Tenant console → Compliance |
| **Chloe, tenant support agent** | Answer "where is my money" quickly | Lacks transfer timeline | Tenant console → Customers/Transactions/Support |
| **David, platform owner** | See revenue across tenants, control pricing, launch tenants | Visibility, risk | Super admin → Dashboard, Revenue, Tenants |
| **Priya, Client MLRO** | Decide escalations, file SARs, regulatory returns | Cross-tenant patterns | Super admin → Compliance |
| **Femi, Client treasury/finance** | Prefund partners, reconcile, settle tenant commission | Breaks, late statements | Super admin → Treasury, Revenue |
| **Ops agent (Client)** | Resolve failed/stuck payouts, provider incidents | Unknown statuses | Super admin → Operations, System health |

## 3. Role catalogue

### 3.1 Platform (super admin) roles — built-in, non-deletable
| Role code | Name | Summary |
|-----------|------|---------|
| `PLATFORM_OWNER` | Owner | Everything, incl. staff admin and maker-checker approvals |
| `PLATFORM_MLRO` | MLRO / Compliance head | All compliance across tenants, SAR, exits, rules |
| `PLATFORM_COMPLIANCE` | Compliance analyst | Review queues across tenants, cannot file SAR or exit |
| `PLATFORM_FINANCE` | Finance & treasury | Revenue, billing, treasury, settlement, ledger adjustments (maker) |
| `PLATFORM_OPS` | Operations | Transfers ops, providers health, payout actions |
| `PLATFORM_SUPPORT` | Support | Read customers/transfers, tickets, escalations |
| `PLATFORM_ADMIN` | Platform admin | Tenants, plans, corridors, providers, settings (no money movement) |
| `PLATFORM_AUDITOR` | Auditor (read-only) | Read all + audit log export |

### 3.2 Tenant roles — built-in + custom roles allowed (T11)
| Role code | Name |
|-----------|------|
| `TENANT_ADMIN` | Tenant admin (all tenant permissions incl. team) |
| `TENANT_COMPLIANCE` | Compliance (first-line review if tenant allowed) |
| `TENANT_FINANCE` | Finance (sub-ledger, statements, billing) |
| `TENANT_OPS` | Operations (transactions actions) |
| `TENANT_SUPPORT` | Support (read + tickets) |
| `TENANT_MARKETING` | Marketing (promo codes, campaigns) |
| `TENANT_VIEWER` | Read-only |

Custom tenant roles can only include permissions from the **tenant permission set** and only those enabled for that tenant's plan.

### 3.3 Business-customer roles
| Role | Can |
|------|-----|
| `BIZ_OWNER` | Everything; manage users; set approval policy |
| `BIZ_ADMIN` | Manage users (not owner), recipients, view all |
| `BIZ_MAKER` | Create recipients (subject to approval) and draft transfers |
| `BIZ_APPROVER` | Approve/reject transfers & recipients created by others |
| `BIZ_VIEWER` | Read-only, statements |

Approval policy (per business): `NONE` | `ONE_APPROVER` | `TWO_APPROVERS`, with optional threshold (e.g. approval only above £1,000). **A user can never approve their own item.**

## 4. Permission codes

Format `domain.resource.action`. Enforced in API guards and reflected in UI (hide/disable). Every permission check is scoped (platform / tenant / customer).

### 4.1 Customer-scope
`cust.profile.read|update`, `cust.recipient.read|create|update|delete`, `cust.transfer.create|read|cancel`, `cust.transfer.approve` (biz), `cust.wallet.read|topup|convert|withdraw`, `cust.statement.read`, `cust.users.manage` (biz), `cust.request.create`, `cust.support.create`.

### 4.2 Tenant-scope
| Permission | ADMIN | COMPL | FIN | OPS | SUPP | MKT | VIEW |
|-----------|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `tenant.dashboard.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `tenant.customer.read` | ✓ | ✓ | ✓ | ✓ | ✓ | – | ✓ |
| `tenant.customer.pii.read` (unmasked) | ✓ | ✓ | – | ✓ | ✓ | – | – |
| `tenant.customer.freeze` | ✓ | ✓ | – | – | – | – | – |
| `tenant.customer.limits.update` (tighten only) | ✓ | ✓ | – | – | – | – | – |
| `tenant.customer.mfa.reset` | ✓ | – | – | – | ✓ | – | – |
| `tenant.transfer.read` | ✓ | ✓ | ✓ | ✓ | ✓ | – | ✓ |
| `tenant.transfer.action` (retry payout, cancel pre-FX, refund request) | ✓ | – | – | ✓ | – | – | – |
| `tenant.compliance.review` (first-line KYC/hold decisions) | ✓* | ✓* | – | – | – | – | – |
| `tenant.compliance.read` | ✓ | ✓ | – | – | – | – | – |
| `tenant.pricing.read` | ✓ | – | ✓ | – | – | ✓ | ✓ |
| `tenant.pricing.update` | ✓ | – | ✓ | – | – | – | – |
| `tenant.corridor.update` | ✓ | – | – | ✓ | – | – | – |
| `tenant.marketing.manage` | ✓ | – | – | – | – | ✓ | – |
| `tenant.ledger.read` | ✓ | – | ✓ | – | – | – | – |
| `tenant.report.read` | ✓ | ✓ | ✓ | ✓ | – | ✓ | ✓ |
| `tenant.support.manage` | ✓ | – | – | ✓ | ✓ | – | – |
| `tenant.complaint.manage` | ✓ | ✓ | – | – | ✓ | – | – |
| `tenant.team.manage` | ✓ | – | – | – | – | – | – |
| `tenant.audit.read` | ✓ | ✓ | – | – | – | – | – |
| `tenant.settings.update` (branding, templates) | ✓ | – | – | – | – | ✓ | – |
| `tenant.billing.read` | ✓ | – | ✓ | – | – | – | – |

\* only if super admin enabled `tenant.compliance_mode = FIRST_LINE` for this tenant (see CF-08). In `STATUS_ONLY` mode these permissions are inert.

### 4.3 Platform-scope
| Permission | OWNER | MLRO | COMPL | FIN | OPS | SUPP | ADMIN | AUDIT |
|-----------|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `platform.dashboard.read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `platform.revenue.read` | ✓ | – | – | ✓ | – | – | – | ✓ |
| `platform.tenant.manage` (create/edit/suspend) | ✓ | – | – | – | – | – | ✓ | – |
| `platform.tenant.approve_live` (checker) | ✓ | ✓ | – | – | – | – | – | – |
| `platform.tenant.impersonate_readonly` | ✓ | ✓ | – | – | ✓ | ✓ | ✓ | – |
| `platform.plan.manage` | ✓ | – | – | ✓ | – | – | ✓ | – |
| `platform.billing.manage` | ✓ | – | – | ✓ | – | – | – | – |
| `platform.pricing.propose` (maker) | ✓ | – | – | ✓ | – | – | ✓ | – |
| `platform.pricing.approve` (checker) | ✓ | – | – | ✓ | – | – | – | – |
| `platform.corridor.manage` | ✓ | – | – | – | ✓ | – | ✓ | – |
| `platform.provider.manage` | ✓ | – | – | – | ✓ | – | ✓ | – |
| `platform.compliance.review` | ✓ | ✓ | ✓ | – | – | – | – | – |
| `platform.compliance.mlro` (final decisions, SAR, exit) | ✓ | ✓ | – | – | – | – | – | – |
| `platform.compliance.rules.manage` | – | ✓ | – | – | – | – | – | – |
| `platform.treasury.read` | ✓ | – | – | ✓ | ✓ | – | – | ✓ |
| `platform.ledger.adjust.propose` | ✓ | – | – | ✓ | – | – | – | – |
| `platform.ledger.adjust.approve` | ✓ | – | – | ✓ | – | – | – | – |
| `platform.recon.suspense.post` (post an unexplained bank credit to suspense, P-12; added with P13-02, OQ-96 d) | ✓ | – | – | ✓ | – | – | – | – |
| `platform.settlement.run` | ✓ | – | – | ✓ | – | – | – | – |
| `platform.transfer.action` | ✓ | ✓ | – | – | ✓ | – | – | – |
| `platform.reports.regulatory` | ✓ | ✓ | – | ✓ | – | – | – | ✓ |
| `platform.staff.manage` | ✓ | – | – | – | – | – | – | – |
| `platform.settings.manage` | ✓ | – | – | – | – | – | ✓ | – |
| `platform.settings.approve` (2nd approver, BR-ST-02; added with P21-03) | ✓ | – | – | – | – | – | ✓ | – |
| `platform.audit.read` | ✓ | ✓ | – | – | – | – | – | ✓ |
| `platform.pii.read` (unmasked) | ✓ | ✓ | ✓ | – | ✓ | ✓ | – | – |

## 5. Maker-checker controls (four-eyes)

| Action | Maker permission | Checker permission | Rule |
|--------|-----------------|-------------------|------|
| Platform pricing change (base margin, fee, tenant floor/cap) | `platform.pricing.propose` | `platform.pricing.approve` | Checker ≠ maker; effective time ≥ now |
| Manual ledger adjustment | `platform.ledger.adjust.propose` | `platform.ledger.adjust.approve` | Mandatory reason + attachment |
| Tenant settlement/commission run | `platform.settlement.run` (prepare) | different FIN/OWNER (approve) | |
| Tenant go-live | `platform.tenant.manage` | `platform.tenant.approve_live` | Go-live checklist complete |
| Customer exit / SAR | `platform.compliance.review` (recommend) | `platform.compliance.mlro` | |
| Refund above threshold (default £1,000) | `*.transfer.action` | `platform.transfer.action` | |
| Provider live-credential change | `platform.provider.manage` | `PLATFORM_OWNER` | Secrets never displayed after save |
| Business customer transfer (policy-driven) | `BIZ_MAKER` | `BIZ_APPROVER` | |

## 6. Access rules (cross-cutting)
1. Staff accounts require MFA (TOTP or passkey). Platform staff: passkey or TOTP + optional IP allow-list.
2. PII masked by default (name partially, account numbers last 4, DOB year only) unless `*.pii.read`; every unmasked view is audit-logged.
3. Tenant staff can never query outside their `tenant_id` (enforced by RLS, not only by code).
4. Platform staff access tenant data through platform endpoints; "impersonate" opens tenant console **read-only** with a banner and audit trail.
5. Staff session idle timeout 15 min; absolute 12 h. Customer web idle 10 min; mobile re-auth by biometrics/PIN after 5 min background.
6. Deactivated staff lose access immediately (Supabase admin sign-out of all sessions + staff status checked on every request + short access-token TTL ≤ 15 min).
7. OnPoint engineers: no standing Prod data access; break-glass role with time-boxed approval by `PLATFORM_OWNER`, fully logged.
