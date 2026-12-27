// story: P19-02, P22-02, P22-03 · 08 §3 · Entry point for Vercel Node functions (region lhr1;
// the deployment comes with the deploy story). Vercel serves the default-exported Hono app.
// DATABASE_URL (app_user) with SUPABASE_URL and FIELD_ENC_KEY enables the /v1/tenant routes and
// backs /health/deep; DATABASE_URL_PLATFORM
// (app_platform) with JOB_TOKEN_SECRET and CRON_SECRET enables the worker at /internal/jobs/*;
// DATABASE_URL with AUTH_HOOK_SECRET and CONNECTOR_MODE enables the Supabase Auth hooks (P22-04).
import { createDatabase, databaseHealthCheck, type Kysely } from '@nexus/db';
import { createAuthAdmin } from '@nexus/db/admin';
import { createApp } from './app';
import { databaseActorResolver, supabaseTokenVerifier } from './http/auth';
import { accountRecipientResolver } from './http/routes/auth-hooks';
import { supabasePasswordAuth } from './http/routes/me-login';
import { hookSecretKey } from './http/standard-webhook';
import {
  MockInProductionError,
  accountsPort,
  breachedPasswordPort,
  cardPort,
  fxRatePort,
  isMockKyc,
  kycPort,
  companyRegistryPort,
  documentPorts,
  messagingPorts,
  type DocumentPorts,
  nameEnquiryPort,
  screeningPort,
} from './modules/integrations';
import type { InviteDeps } from './modules/customers';
import { createStepUp, deriveKey } from './modules/identity';
import { kycWebhookSource } from './modules/kyc';
import { createIdempotencyStore, type IdempotencyDb } from './modules/jobs';
import {
  ALL_ENTITLED,
  createApprovalService,
  createPlatformSettingsLoader,
  createSettingsService,
  createSwitchResolver,
  type SettingsDb,
} from './modules/platform-settings';
import { createTenantFeatureReader, type TenantFeatureDb } from './modules/tenancy';
import { envKeyProvider, tenantKeyring } from './security';
import { requiredBffSecret } from './security/startup-secrets';
import { assertJobSecrets, consumers } from './worker';

const env = process.env;
// OQ-158: no start on Vercel without the website's shared secret, nor anywhere with a short one.
const bffSecret = requiredBffSecret(env);
const db = env.DATABASE_URL ? createDatabase({ connectionString: env.DATABASE_URL }) : null;
const platformDb = env.DATABASE_URL_PLATFORM
  ? createDatabase<unknown>({
      connectionString: env.DATABASE_URL_PLATFORM,
      applicationName: 'nexus-worker',
    })
  : null;

// Platform settings (rule 10) are read on the app_platform pool; without it, screens that show a
// setting (T2-02 tier limits) leave it out rather than guess a value.
const settings = platformDb
  ? createSettingsService({
      load: createPlatformSettingsLoader(platformDb as unknown as Kysely<SettingsDb>),
    })
  : undefined;

// Switches and feature flags (rule 10): platform AND plan AND tenant. Without settings, guarded
// routes answer 503 MODULE_DISABLED.
const switches =
  settings && db
    ? createSwitchResolver({
        settings,
        entitlements: ALL_ENTITLED,
        tenantSwitches: createTenantFeatureReader(db as unknown as Kysely<TenantFeatureDb>),
      })
    : undefined;

// One keyring (and key cache) for every route that decrypts tenant data.
const keyring = env.FIELD_ENC_KEY ? tenantKeyring(envKeyProvider(env.FIELD_ENC_KEY)) : null;

const verifyToken = env.SUPABASE_URL
  ? supabaseTokenVerifier({ supabaseUrl: env.SUPABASE_URL })
  : null;

/**
 * P22-04: Supabase Auth delivers its codes through these hooks (messaging ports). A connector mode
 * without adapters yet, or a malformed secret, leaves the hooks out (Supabase then reports the
 * failed delivery) instead of stopping every other route. A mock in production does stop the API
 * (EC-ST-14).
 */
function authHooksOrNothing(database: NonNullable<typeof db>) {
  try {
    return {
      authHooks: {
        secretKey: hookSecretKey(env.AUTH_HOOK_SECRET ?? ''),
        messaging: messagingPorts(env.CONNECTOR_MODE ?? '', env.MOCK_OUTBOX_DIR || undefined),
        recipientOf: accountRecipientResolver(database),
      },
    };
  } catch (error) {
    if (error instanceof MockInProductionError) throw error;
    console.error(
      JSON.stringify({
        level: 'error',
        msg: 'auth hooks not configured',
        name: error instanceof Error ? error.name : typeof error,
      }),
    );
    return {};
  }
}

/**
 * C2-05: forgot password needs the messaging and breached-password ports, the one-time code key
 * (OTP_CODE_KEY, OQ-110) and the Supabase admin client (SUPABASE_SERVICE_ROLE_KEY, G-SB-04: here
 * only). Without any of them the routes answer as if switched off.
 */
function passwordResetOrNothing(database: NonNullable<typeof db>) {
  if (
    !env.CONNECTOR_MODE ||
    !env.OTP_CODE_KEY ||
    !env.SUPABASE_URL ||
    !env.SUPABASE_SERVICE_ROLE_KEY ||
    !env.CUSTOMER_WEB_URL
  ) {
    return {};
  }
  try {
    const messaging = messagingPorts(env.CONNECTOR_MODE, env.MOCK_OUTBOX_DIR || undefined);
    const admin = createAuthAdmin({
      supabaseUrl: env.SUPABASE_URL,
      serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
    });
    return {
      passwordReset: {
        db: database,
        webUrl: env.CUSTOMER_WEB_URL,
        // OQ-147, OQ-160: separate keys derived from OTP_CODE_KEY for the codes and the link.
        otp: {
          ...messaging,
          codeKey: deriveKey(env.OTP_CODE_KEY, 'otp-code'),
          ...(settings ? { settings } : {}),
        },
        linkKey: deriveKey(env.OTP_CODE_KEY, 'pwreset-link'),
        breached: breachedPasswordPort(env.CONNECTOR_MODE),
        setPassword: (authUserId: string, password: string) =>
          admin.setPassword(authUserId, password),
      },
    };
  } catch (error) {
    if (error instanceof MockInProductionError) throw error;
    console.error(
      JSON.stringify({
        level: 'error',
        msg: 'password reset not configured',
        name: error instanceof Error ? error.name : typeof error,
      }),
    );
    return {};
  }
}

/** P5-02, C7-07: live prices and transfers need the FX rate port; only the mock exists yet (rule 9, EC-ST-14). */
function quotesOrNothing(
  database: NonNullable<typeof db>,
  auth: { verifyToken: NonNullable<typeof verifyToken> },
) {
  if (!settings || !env.CONNECTOR_MODE) return {};
  let rates;
  try {
    rates = fxRatePort(env.CONNECTOR_MODE);
  } catch (error) {
    if (error instanceof MockInProductionError) throw error;
    console.error(JSON.stringify({ level: 'error', msg: 'FX rates not configured' }));
    return {};
  }
  const quoteAuth = {
    verifyToken: auth.verifyToken,
    resolveActor: databaseActorResolver(database),
  };
  return {
    quotes: { db: database, auth: quoteAuth, rates, settings },
    // C7-07: creating a transfer locks a quote, so it needs the same rates and settings.
    ...(keyring
      ? {
          transfers: {
            ...acquirer,
            db: database,
            auth: quoteAuth,
            keyring,
            rates,
            settings,
            connectorMode: env.CONNECTOR_MODE,
            idempotency: createIdempotencyStore(database as unknown as Kysely<IdempotencyDb>),
            ...(stepUp ? { stepUp } : {}),
            // C11-04: a correction keeps a payout method only while its switch is on (rule 10).
            ...(switches ? { switches } : {}),
          },
        }
      : {}),
  };
}

/**
 * P1-03: the step-up service (a code to the person's own email, 11 §3). Needs the email port; a mode
 * without adapters leaves it out, and every 🔐 route then refuses (503) instead of skipping the
 * check. A mock in production stops the API (EC-ST-14).
 */
function stepUpOrNothing(database: NonNullable<typeof db>) {
  try {
    return createStepUp({
      db: database,
      email: messagingPorts(env.CONNECTOR_MODE, env.MOCK_OUTBOX_DIR || undefined).email,
      ...(settings ? { settings } : {}),
    });
  } catch (error) {
    if (error instanceof MockInProductionError) throw error;
    console.error(JSON.stringify({ level: 'error', msg: 'step-up not configured' }));
    return undefined;
  }
}
const stepUp = db ? stepUpOrNothing(db) : undefined;

/**
 * C2-01: customer sign-up. Needs the messaging and breached-password ports, the Auth admin API (the
 * service role key, used only here and in packages/db/admin, G-SB-04), the alias key and the code
 * key. Anything missing leaves sign-up out (503); a mock in production stops the API (EC-ST-14).
 */
function signupOrNothing(database: NonNullable<typeof db>) {
  if (
    !env.SUPABASE_URL ||
    !env.SUPABASE_SERVICE_ROLE_KEY ||
    !env.LOGIN_ALIAS_KEY ||
    !env.PLATFORM_DOMAIN ||
    !env.OTP_CODE_KEY
  ) {
    return {};
  }
  // OQ-147: a short secret stops the API at start-up rather than weakening every code.
  if (env.OTP_CODE_KEY.length < 32) throw new Error('OTP_CODE_KEY must be at least 32 characters');
  try {
    const messaging = messagingPorts(env.CONNECTOR_MODE, env.MOCK_OUTBOX_DIR || undefined);
    return {
      signup: {
        db: database,
        aliasKey: env.LOGIN_ALIAS_KEY,
        platformDomain: env.PLATFORM_DOMAIN,
        // OQ-147: separate keys per use; deriveKey refuses a secret under 32 characters.
        codeKey: deriveKey(env.OTP_CODE_KEY, 'otp-code'),
        emailHashKey: deriveKey(env.OTP_CODE_KEY, 'signup-email-hash'),
        email: messaging.email,
        sms: messaging.sms,
        breached: breachedPasswordPort(env.CONNECTOR_MODE),
        authAdmin: createAuthAdmin({
          supabaseUrl: env.SUPABASE_URL,
          serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
        }),
        ...(settings ? { settings } : {}),
      },
    };
  } catch (error) {
    if (error instanceof MockInProductionError) throw error;
    console.error(JSON.stringify({ level: 'error', msg: 'sign-up not configured' }));
    return {};
  }
}

/** C4-01: the company registry port (mock only so far); without it the business routes answer 503. */
function registryOrNothing() {
  try {
    return { registry: companyRegistryPort(env.CONNECTOR_MODE) };
  } catch (error) {
    if (error instanceof MockInProductionError) throw error;
    return {};
  }
}

/**
 * C4-11, C4-12: object storage and malware scan, and the email port for each person's own ID link
 * (mocks only so far). API_PUBLIC_URL is where the mock storage's signed URLs point; CUSTOMER_WEB_URL
 * is the website the ID link opens.
 */
function businessPortsOrNothing() {
  const out: { documents?: DocumentPorts; invites?: InviteDeps } = {};
  try {
    out.documents = documentPorts(
      env.CONNECTOR_MODE,
      env.API_PUBLIC_URL || 'http://localhost:3002',
      env.MOCK_STORAGE_DIR || undefined,
    );
  } catch (error) {
    if (error instanceof MockInProductionError) throw error;
  }
  try {
    out.invites = {
      email: messagingPorts(env.CONNECTOR_MODE, env.MOCK_OUTBOX_DIR || undefined).email,
      webUrl: env.CUSTOMER_WEB_URL || 'http://localhost:3000',
    };
  } catch (error) {
    if (error instanceof MockInProductionError) throw error;
  }
  return out;
}

/** C6-02: the name enquiry port (mock only so far); without it adding a recipient answers 503. */
function nameEnquiryOrNothing() {
  try {
    return { nameEnquiry: nameEnquiryPort(env.CONNECTOR_MODE) };
  } catch (error) {
    if (error instanceof MockInProductionError) throw error;
    return {};
  }
}

/** C8-02: the card acquirer port (mock only until the acquirer signs, OQ-39). */
function cardPortOrNothing() {
  if (!env.CONNECTOR_MODE) return {};
  try {
    return {
      card: cardPort(env.CONNECTOR_MODE, {
        mockWebhookSecret: env.MOCK_CARD_WEBHOOK_SECRET,
        mockChallengeUrl: env.MOCK_CARD_CHALLENGE_URL,
      }),
    };
  } catch (error) {
    if (error instanceof MockInProductionError) throw error;
    console.error(JSON.stringify({ level: 'error', msg: 'card acquirer not configured' }));
    return {};
  }
}

/** P8-03: re-screening a hold needs the screening port and the tenants' keys (mock only so far). */
function screeningOrNothing() {
  if (!env.CONNECTOR_MODE || !keyring) return {};
  try {
    return { rescreen: { screening: screeningPort(env.CONNECTOR_MODE), keyring } };
  } catch (error) {
    if (error instanceof MockInProductionError) throw error;
    return {};
  }
}

// Built once: the transfer's pay step and the card routes share it.
const acquirer = cardPortOrNothing();

/** P9-01: the ID provider port (mock only until the provider is signed, 12 §3). */
function kycOrNothing() {
  if (!env.CONNECTOR_MODE) return undefined;
  try {
    return kycPort(env.CONNECTOR_MODE, { mockWebhookSecret: env.MOCK_KYC_WEBHOOK_SECRET });
  } catch (error) {
    if (error instanceof MockInProductionError) throw error;
    console.error(JSON.stringify({ level: 'error', msg: 'KYC provider not configured' }));
    return undefined;
  }
}
const idProvider = kycOrNothing();

// C7-09 (OQ-71), P9-01: the providers whose webhooks the intake accepts.
const webhookSources = [
  ...(acquirer.card ? [acquirer.card] : []),
  ...(idProvider ? [kycWebhookSource(idProvider)] : []),
];

/** C8-02: saved cards and the hosted-fields configuration. */
function cardsOrNothing(
  database: NonNullable<typeof db>,
  auth: { verifyToken: NonNullable<typeof verifyToken> },
) {
  const { card } = acquirer;
  if (!settings || !card) return {};
  return {
    cards: {
      db: database,
      auth: { verifyToken: auth.verifyToken, resolveActor: databaseActorResolver(database) },
      card,
      settings,
    },
    // Mock only (EC-ST-14: cardPort refuses the mock in production).
    ...(env.CONNECTOR_MODE === 'mock' && env.MOCK_CARD_WEBHOOK_SECRET
      ? { mockCard: { db: database, card, webhookSecret: env.MOCK_CARD_WEBHOOK_SECRET } }
      : {}),
  };
}

/** P13-01: the safeguarding bank feed for reconciliation (mock only so far); without it imports answer 503. */
function accountsOrNothing() {
  try {
    return { accounts: accountsPort(env.CONNECTOR_MODE) };
  } catch (error) {
    if (error instanceof MockInProductionError) throw error;
    return {};
  }
}

// Without these (unit tests, contract generation) the routes that need them refuse requests or are absent.
const app = createApp({
  // OQ-148: the customer website's shared secret for X-Client-IP.
  ...(bffSecret ? { bffSecret } : {}),
  healthChecks: db ? [databaseHealthCheck(db)] : [],
  ...(db && env.SUPABASE_URL && keyring
    ? {
        tenant: {
          db,
          auth: {
            verifyToken: verifyToken ?? supabaseTokenVerifier({ supabaseUrl: env.SUPABASE_URL }),
            resolveActor: databaseActorResolver(db),
          },
          keyring,
          ...(settings ? { settings } : {}),
          idempotency: createIdempotencyStore(db as unknown as Kysely<IdempotencyDb>),
          ...(stepUp ? { stepUp } : {}),
          ...(settings ? { approvals: createApprovalService({ settings }) } : {}),
        },
        // C6-01: the customer's own routes, same pool, verifier and keyring.
        customer: {
          db,
          auth: {
            verifyToken: verifyToken ?? supabaseTokenVerifier({ supabaseUrl: env.SUPABASE_URL }),
            resolveActor: databaseActorResolver(db),
          },
          keyring,
          ...nameEnquiryOrNothing(),
          ...registryOrNothing(),
          ...businessPortsOrNothing(),
          ...(settings ? { settings } : {}),
          idempotency: createIdempotencyStore(db as unknown as Kysely<IdempotencyDb>),
          ...(stepUp ? { stepUp } : {}),
          ...(idProvider ? { kyc: idProvider } : {}),
        },
        // C11-01: the customer's name and 30-day allowance (the limits are platform settings).
        ...(settings
          ? {
              account: {
                db,
                auth: {
                  verifyToken:
                    verifyToken ?? supabaseTokenVerifier({ supabaseUrl: env.SUPABASE_URL }),
                  resolveActor: databaseActorResolver(db),
                },
                keyring,
                settings,
              },
            }
          : {}),
        // C9-01: wallet balances, behind modules.wallet.
        wallet: {
          db,
          auth: {
            verifyToken: verifyToken ?? supabaseTokenVerifier({ supabaseUrl: env.SUPABASE_URL }),
            resolveActor: databaseActorResolver(db),
          },
          ...(switches ? { switches } : {}),
          // C9-02, C9-08: top-ups (🔐, Idempotency-Key) and the wallet cap.
          keyring,
          ...(settings ? { settings } : {}),
          idempotency: createIdempotencyStore(db as unknown as Kysely<IdempotencyDb>),
          ...(stepUp ? { stepUp } : {}),
          ...(acquirer.card ? { card: acquirer.card } : {}),
          connectorMode: env.CONNECTOR_MODE,
        },
        // C9-05, C12-01: monthly statements from the ledger, with the month's transfers.
        ...(settings
          ? {
              statements: {
                db,
                auth: {
                  verifyToken:
                    verifyToken ?? supabaseTokenVerifier({ supabaseUrl: env.SUPABASE_URL }),
                  resolveActor: databaseActorResolver(db),
                },
                keyring,
                settings,
              },
            }
          : {}),
      }
    : {}),
  ...(db && verifyToken ? quotesOrNothing(db, { verifyToken }) : {}),
  ...(db && verifyToken ? cardsOrNothing(db, { verifyToken }) : {}),
  // P1-03: POST /v1/me/step-up/{id}/verify, for customers and tenant staff.
  ...(db && verifyToken && stepUp
    ? {
        stepUp: {
          db,
          auth: { verifyToken, resolveActor: databaseActorResolver(db) },
          stepUp,
        },
      }
    : {}),
  // C2-03: customer sign-in through the API (alias logins, OQ-38).
  ...(db &&
  verifyToken &&
  env.SUPABASE_URL &&
  env.SUPABASE_PUBLISHABLE_KEY &&
  env.LOGIN_ALIAS_KEY &&
  env.PLATFORM_DOMAIN
    ? {
        customerLogin: {
          db,
          aliasKey: env.LOGIN_ALIAS_KEY,
          platformDomain: env.PLATFORM_DOMAIN,
          verifyToken,
          resolveActor: databaseActorResolver(db),
          ...supabasePasswordAuth(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY),
        },
      }
    : {}),
  // C2-01: customer sign-up (alias logins, OQ-38; codes by email and SMS).
  ...(db ? signupOrNothing(db) : {}),
  ...(db ? { publicLegal: { db, ...(settings ? { settings } : {}) } } : {}),
  // P13-01, P13-02: platform staff reconcile on the app_platform pool (OQ-63); sign-in is resolved on
  // the app_user pool like every other caller.
  ...(db && platformDb && verifyToken
    ? {
        platformRecon: {
          auth: { verifyToken, resolveActor: databaseActorResolver(db) },
          platformDb,
          ...accountsOrNothing(),
        },
      }
    : {}),
  // C2-05: forgot password (email link, code to the phone, every session ended).
  ...(db ? passwordResetOrNothing(db) : {}),
  // P22-04: Supabase Auth delivers its codes through these hooks (messaging ports).
  ...(db && env.AUTH_HOOK_SECRET && env.CONNECTOR_MODE ? authHooksOrNothing(db) : {}),
  // C7-09 (OQ-71): the card acquirer's webhooks are verified by its port, stored once and applied
  // by the worker (POST /v1/webhooks/{provider}, P6-02).
  // P8-03: the MLRO's compliance cases (platform pool; the actor is resolved on the app_user pool).
  ...(db && platformDb && verifyToken
    ? {
        platform: {
          auth: { verifyToken, resolveActor: databaseActorResolver(db) },
          db: platformDb,
          ...screeningOrNothing(),
        },
      }
    : {}),
  // T4-01: the KYC review queue, the tenant's first line (app_user pool) and the MLRO (platform pool).
  ...(db && keyring && settings
    ? (() => {
        const { documents } = businessPortsOrNothing();
        if (!documents) return {};
        return {
          tenantKyc: {
            db,
            keyring,
            settings,
            storage: documents.storage,
            ...(stepUp ? { stepUp } : {}),
          },
          ...(platformDb && verifyToken
            ? {
                platformKyc: {
                  auth: { verifyToken, resolveActor: databaseActorResolver(db) },
                  db: platformDb,
                  keyring,
                  settings,
                  storage: documents.storage,
                },
              }
            : {}),
        };
      })()
    : {}),
  ...(platformDb && webhookSources.length > 0
    ? { webhooks: { platformDb, sources: webhookSources } }
    : {}),
  // P9-01: the mock ID provider's "complete" call (mock only; production refuses the mock).
  ...(platformDb && idProvider && isMockKyc(idProvider)
    ? { mockKyc: { platformDb, kyc: idProvider } }
    : {}),
  ...(platformDb && env.JOB_TOKEN_SECRET && env.CRON_SECRET
    ? {
        worker: {
          db: platformDb,
          consumers,
          secrets: assertJobSecrets({
            jobTokenSecret: env.JOB_TOKEN_SECRET,
            cronSecret: env.CRON_SECRET,
          }),
        },
      }
    : {}),
});

export default app;
