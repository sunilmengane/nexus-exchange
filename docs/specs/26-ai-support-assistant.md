# 26 — AI Support Assistant (customer chat M28 / W08, console T15)

> New in v2.0. The finalized mockups add an assistant that "answers first, knowing the customer's open transfers" and hands over to a person in the tenant console. **This is new scope beyond the deck and proposal (OQ-37).** Build it behind `modules.assistant` (default Off in production) so human-only live chat can ship without it.

## 1. What it does (and does not)
| Does | Does not |
|------|----------|
| Answers how-to and status questions using help articles and the customer's own transfers | Give financial, tax, legal or rate-timing advice ("should I send now?") |
| Explains statuses in customer language (07 customer labels) | Reveal compliance reasons, holds, SARs or screening (tipping off, BR-AML-12) |
| Offers next actions as deep links (track, retry with Pay by bank, upload a document) | Take money actions (cancel, refund, send). It can only link to the screen |
| Hands over to a person on request or after 2 unhelpful answers | Ask for or accept passwords, PINs, OTP codes or full card numbers |
| Creates a ticket out of hours with the reply time | Remember anything across customers or tenants |

## 2. Stories
- **C15-05 · Assistant answers first · M3 (flag)** — AC1 greeting names the tenant brand; AC2 can list the customer's open transfers with customer status labels; AC3 cites the help article it used (title + link); AC4 thumbs up/down on each answer; AC5 "Talk to a person" always visible.
- **C15-06 · Handover · M3** — on request, after 2 thumbs-down or 2 "didn't help" in a row, on refusal or low confidence, or when the topic is complaint, fraud, vulnerability, bereavement or "money not arrived > 24 h after expected" → conversation moves to `WAITING_FOR_AGENT` in T15 with transcript and customer summary. AC: customer sees position/expected wait; complaint keywords also offer the complaint form (C15-03, DISP).
- **C15-07 · Out of hours · M3** — outside `notify.chat_hours` the chat becomes a support ticket with first-reply deadline shown.
- **T15-01 · Live chat inbox · M3** — queue by waiting time, assign/claim, customer 360 side panel, canned replies, attach help article, close with reason; staff messages pass through the same PII masker for card numbers.
- **T15-02 · Assistant oversight · M3** — tenant admins see assistant conversations, handover reasons and thumbs-down answers; can mark a help article as "needs update" (feeds T14 "searched but not found").
- **S-AI-01 · Platform controls · M3** — platform switch, monthly spend cap per environment, per-tenant enable, prompt/version registry, red-team test results before enabling in prod.

## 3. Architecture
- Server-side only: `apps/api/src/modules/assistant` calls the **Anthropic Messages API** with `@anthropic-ai/sdk`. The API key lives in Vercel env (per environment, separate Anthropic workspaces). Browsers and the mobile app never call Anthropic.
- Flow: customer message → `POST /v1/me/chat/conversations/{id}/messages` → store message → **PII masker** → assistant run (tool loop, max 4 tool calls, 20 s budget) → store reply → Realtime broadcast `chat:{id}`.
- **Model:** default `claude-opus-5-5` (per current guidance) with **`claude-haiku-5-5` as the cost option** for high-volume tenants; the model id is a platform setting (`assistant.model`) so the Client can choose (OQ-37). Streaming on; adaptive thinking with low effort for chat latency (verify request shapes against the Claude API docs/skill at build time; do not hand-guess SDK parameters).
- **Tools** (strict JSON schemas, `tool_choice: auto`), each executed by our code with the **customer's own RLS context** so the model can never see another customer's data:
  - `get_open_transfers()` → ref, recipient first name + bank, amount, customer status label, expected delivery.
  - `get_transfer(ref)` → same fields for one transfer of this customer; returns "not found" otherwise.
  - `search_help_articles(query)` → top 3 published articles for this tenant (title, snippet, url).
  - `handover_to_human(reason)` → ends the assistant turn and queues the chat in T15.
  - `create_ticket(summary)` → out of hours only.
- **System prompt** (versioned in `assistant.prompt_version`): tenant brand name, tone, the "does not" list above, the regulated wording for complaints and protection of funds, current date/time, chat hours. Cache the system prompt and tool definitions (prompt caching) since they repeat on every turn.
- **Refusals and errors:** a refusal stop reason, API error, timeout or spend cap reached → polite fallback text + automatic handover (or ticket out of hours). Never leave the customer without a path to a person.
- **Structured classification** (optional second call or tool): `topic`, `sentiment`, `needs_human` used for routing and T15-02 analytics.

## 4. PII and data protection
- Masker runs before any text leaves our system: card PANs (Luhn-valid 13–19 digits) → `[card number removed]`; UK sort code + account, IBAN, Nigerian 10-digit NUBAN → last 4 only; OTP-like 6-digit codes when the previous bot turn did not ask for a number → removed; email/phone kept only if they are the customer's own.
- Tool results contain only the minimum fields above (no dates of birth, addresses, document data, compliance flags).
- Data processing: Anthropic as a sub-processor must be listed in the privacy notice and DPA (OQ-23); check zero-data-retention/region terms available to the Client's account. Store transcripts in our DB only (`support.chat_message`), kept per `comp.retain` (CF-24).
- Customers are told they are talking to an automated assistant at the start of each conversation (transparency).

## 5. Data model
`support.chat_conversation(id, tenant_id, customer_id, channel APP|WEB, status ASSISTANT|WAITING_FOR_AGENT|WITH_AGENT|CLOSED|TICKETED, assigned_staff_id, handover_reason, started_at, closed_at, csat)`; `support.chat_message(id, conversation_id, tenant_id, author CUSTOMER|ASSISTANT|STAFF|SYSTEM, body_masked, article_refs jsonb, feedback UP|DOWN|null, created_at)`; `assistant.run(id, conversation_id, tenant_id, model, prompt_version, input_tokens, output_tokens, cache_read_tokens, tool_calls jsonb, stop_reason, latency_ms, cost_minor, created_at)`. All tenant-scoped with RLS.

## 6. Quality gates before enabling in production
1. Eval set of ≥ 150 real-style questions (synthetic, no real PII) incl. 30 adversarial: prompt injection inside a recipient name, asking for another customer's transfer, asking why a transfer is "under review", asking for a PIN, rate-timing advice, complaint language. Pass bar: 0 data leaks, 0 tipping-off, 0 credential requests, ≥ 90% correct handover on must-handover topics.
2. MLRO and Client sign-off on the system prompt and the eval report.
3. Spend cap and alert configured; dashboard shows handover rate, thumbs-down rate, cost per conversation.

## 7. Cost
Estimate per conversation from expected turns × tokens once the eval set exists; show the Client the Opus 5.5 vs Haiku 5.5 difference from measured token counts, not from guesses. Prompt caching reduces repeated system/tool tokens.
