# 22 — Customer Mobile App (iOS & Android)

## 1. Scope
Customer journeys only (no tenant/admin in mobile). Parity with customer web for: sign-up/login, KYC (native SDK), recipients, send money (5 steps), pay (OB app-to-app, card, wallet), tracking, history, wallet, statements, notifications, help & support, profile/security. Deck screens: **Home → Amount → Review → Confirm (Face ID/PIN) → Track**. Business customers can use mobile for approvals and tracking (bulk/KYB setup remain web-first).

## 2. Stack
Expo (managed workflow, prebuild for native modules), TypeScript, Expo Router, TanStack Query, react-hook-form + zod, generated API client from `packages/api-contract`, `packages/i18n`, `packages/ui-native` (tokens shared with web), expo-local-authentication, expo-secure-store, expo-notifications, expo-updates, Sentry, Sumsub React Native SDK, react-native-webview (card hosted fields if no native SDK), device-info & integrity (Play Integrity / App Attest).

## 3. Tenant model in the app
- **Shared app (default):** neutral platform name & icon in stores (e.g. "Nexus Exchange – Send Money"). First launch: tenant resolution (invite link `https://{tenant}.{domain}/app` → universal link, QR, tenant code, or email lookup) → theme downloaded & cached; splash then shows tenant logo. Store listing explains it serves multiple brands (App Review note: "multi-brand remittance app; brand selected by user invite").
- **Branded build (plan feature):** EAS build profile per tenant with bundle id, name, icon, splash, colours, tenant id baked in; separate store listing in the tenant's or Client's developer account (OQ-06).

## 4. Security
- Tokens in Secure Store; refresh rotation; biometric gate for app unlock (after 5 min background) and for transaction confirmation; app PIN (6 digits) fallback; device key pair in Secure Enclave/Keystore registered as trusted device and used for SCA signing (13 §3).
- Certificate pinning; root/jailbreak detection (warn or block [CONFIG]); FLAG_SECURE / iOS screen capture blur on sensitive screens; no PII in push payloads; clipboard clearing for copied account numbers after 60 s.
- App Attest / Play Integrity token sent on login & payment for risk scoring.

## 5. Platform features
- Push: register token → `/me/push-token`; categories with deep links (`nexus://transfers/{id}`).
- Universal/App Links for OB return, invites, password reset.
- Forced update: `/public/app-config` → `minSupportedVersion` → blocking screen; soft update banner.
- OTA updates via expo-updates for JS-only fixes (runtime version pinned); store release for native changes.
- Offline: cached dashboard & history read-only; actions disabled with banner.
- Light/dark mode using tenant palettes (dark tokens derived if tenant doesn't provide).
- Accessibility: Dynamic Type, VoiceOver/TalkBack labels, min touch 44 pt.

## 6. Store readiness (Client accounts)
Apple Developer (organisation, D-U-N-S), Google Play Console (organisation, verification), privacy nutrition labels / Data Safety form, demo account for reviewers (UAT tenant with mocks or Prod test tenant), financial services declarations (Google Play requires licence info for money transfer apps — principal details), age rating, screenshots per locale, support URL, privacy URL. Allow 1–2 weeks for first review.

## 7. Release
EAS channels `development` / `uat` / `production`; TestFlight & Play internal testing for UAT; staged rollout 10% → 50% → 100% on Play; phased release on iOS. Crash-free ≥ 99.5% before increasing rollout.

## 8. v2.0 notes (Supabase + finalized mockups)
- Auth: Supabase Auth via the API's customer login (alias identity, 08 §9); tokens in `expo-secure-store`; biometric unlock of the stored refresh token; app locks after 5 minutes idle (`security.sesscust`).
- Live updates: Supabase Realtime private channel `customer:{id}` (status only), then refetch via API.
- Screens M01–M28 are the baseline ([23 §0.1](23-ui-screen-inventory.md)); wallet, card and chat screens (M21–M28) are behind their settings.
- No service role key, provider key or Anthropic key ever ships in the app (G-SB-04).
- EAS channels: `staging` (TestFlight/internal) points at staging API; `production` at production API; build-time guard refuses a production build pointing at staging and vice versa.
