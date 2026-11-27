# 18 — Reporting, Analytics and Metric Definitions

All dashboards read from the reporting store (materialised views on the primary; optional Supabase read replica later). Metric definitions below are **canonical** — reuse them everywhere so super admin, tenant and exports agree.

## 1. Metric dictionary
| Metric | Definition |
|--------|-----------|
| Volume | Σ `send` (source ccy, converted to GBP at quote mid for mixed-currency views) of transfers reaching `FUNDS_RECEIVED` in period, excluding later `REFUNDED` (shown separately) |
| Transfers | Count of transfers reaching `COMPLETED` in period (also "initiated", "funded" variants labelled explicitly) |
| Success rate | COMPLETED ÷ (COMPLETED + REFUNDED after funding + PAYOUT_FAILED unresolved) for transfers funded in period |
| Avg delivery time | median(`completed_at − funds_received_at`) |
| Gross revenue (Client) | Σ `REV_CLIENT_FX` + `REV_CLIENT_FEE` + `REV_COST_RECOVERY` + `REV_SUBSCRIPTION` + `REV_USAGE` + `REV_SETUP` credits (net of reversals) |
| Provider costs | Σ `EXP_PAYIN_FEES`, `EXP_PAYOUT_FEES` (GBP equiv), KYC/screening/messaging cost allocations (from provider invoices, monthly), FX spread (informational from quotes) |
| Net revenue (Client) | Gross revenue − provider costs − `EXP_FX_SLIPPAGE` (net) − losses borne by Client |
| Tenant commission | Σ credits on `TENANT_COMMISSION_PAYABLE` − promo expense − allocated losses |
| Take rate | (Client FX + Client fee + cost recovery + tenant commission) ÷ volume |
| Active customer (monthly) | Customer with ≥ 1 funded transfer or wallet movement in month (billing definition — must match plan "active customer") |
| MAU (engagement) | Customers with ≥ 1 authenticated session in 30 days |
| Funnel | Sign-up → KYC started → KYC approved → first transfer funded → second transfer within 60 days |
| Held rate | Transfers entering `ON_HOLD` ÷ funded |
| Health score | S3-03 weighted composite |

## 2. Dashboards
- **Super admin S1/S2/S8/S15** (deck slide 6 layout): top KPI row; revenue by stream; top tenants; decisions today; funnel; ops health.
- **Tenant T1/T9**: own KPIs; tenant revenue only.
- **Customer C12**: personal spending.

## 3. Reports (exports)
| Report | Audience | Format | Schedule |
|--------|----------|--------|---------|
| Transactions (detailed) | Tenant, Platform | CSV | On demand / daily |
| Revenue by tenant/corridor/stream | Platform | CSV/PDF | Monthly |
| Commission statement | Tenant, Platform | PDF/CSV | Monthly |
| Invoices | Tenant | PDF | Monthly |
| Customer growth & funnel | Tenant, Platform | CSV | Weekly |
| Compliance summary (counts, SLAs) | Tenant (own), Platform | CSV | Weekly |
| SAR register | MLRO only | CSV | On demand |
| Safeguarding reconciliation | Platform finance | PDF/CSV | Daily |
| Safeguarding return dataset | Platform | CSV | Monthly |
| Complaints return dataset | Platform | CSV | Half-yearly/as FCA requires |
| Agent list | Platform | CSV | On demand |
| Consumer Duty outcomes (price/value, support times, complaints themes, vulnerable customers outcomes) | Platform | PDF | Quarterly |
| Trial balance & journal export | Platform finance | CSV | Daily / monthly |

## 4. Product analytics events (web + mobile)
`app_open`, `signup_started`, `signup_completed`, `otp_verified`, `kyc_step_viewed{step}`, `kyc_submitted`, `recipient_add_started`, `name_enquiry_result{status}`, `quote_viewed{corridor,amountBand}`, `review_viewed`, `transfer_confirmed`, `payment_method_selected{method}`, `payment_completed`, `transfer_tracked`, `help_article_viewed`, `ticket_created`. Props never include PII. Consent-gated on web.

## v2.0 additions
- **Tenant finance view (T1-05):** from ledger + commercial config (OQ-43); tenant share only.
- **Help insights (T18-02):** top searches, searched-but-not-found, article helpfulness.
- **Chat and assistant (T15-02, S16-07):** conversations, handover rate and reasons, thumbs-down rate, first-reply time, cost per conversation.
- **Integrations health (S16-01):** uptime, latency, success rate per connector from `integration.call_log`.
- **Product analytics:** Mixpanel optional and Off; if enabled, pseudonymous events only and behind the cookie consent "analytics" category.
- Reporting views are Postgres materialised views refreshed by `pg_cron`; heavy exports run as chunked jobs to `exports` bucket with 24 h signed links.
