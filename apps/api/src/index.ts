// story: P19-02, P22-02, P22-03 · 08 §3 · Entry point for Vercel Node functions (region lhr1;
// the deployment comes with the deploy story). Vercel serves the default-exported Hono app.
// DATABASE_URL (app_user) with SUPABASE_URL and FIELD_ENC_KEY enables the /v1/tenant routes and
// backs /health/deep; DATABASE_URL_PLATFORM
// (app_platform) with JOB_TOKEN_SECRET and CRON_SECRET enables the worker at /internal/jobs/*;
// DATABASE_URL with AUTH_HOOK_SECRET and CONNECTOR_MODE enables the Supabase Auth hooks (P22-04).
import { createDatabase, databaseHealthCheck, type Kysely } from '@nexus/db';
import { createApp } from './app';
import { databaseActorResolver, supabaseTokenVerifier } from './http/auth';
import { accountRecipientResolver } from './http/routes/auth-hooks';
import { supabasePasswordAuth } from './http/routes/me-login';
import { hookSecretKey } from './http/standard-webhook';
import {
  MockInProductionError,
  fxRatePort,
  companyRegistryPort,
  messagingPorts,
  nameEnquiryPort,
  openBankingPort,
} from './modules/integrations';
import { createIdempotencyStore, type IdempotencyDb } from './modules/jobs';
import {
  createPlatformSettingsLoader,
  createSettingsService,
  type SettingsDb,
} from './modules/platform-settings';
import { envKeyProvider, tenantKeyring } from './security';
import { assertJobSecrets, consumers } from './worker';

const env = process.env;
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
            db: database,
            auth: quoteAuth,
            keyring,
            rates,
            settings,
            idempotency: createIdempotencyStore(database as unknown as Kysely<IdempotencyDb>),
            ...payByBankOrNothing(),
          },
        }
      : {}),
  };
}

/** C8-01: pay by bank (mock only so far). Without it paying answers PAYMENT_METHOD_UNAVAILABLE. */
const openBanking = (() => {
  try {
    return openBankingPort(env.CONNECTOR_MODE, {
      mockWebhookSecret: env.MOCK_OPEN_BANKING_WEBHOOK_SECRET,
      mockAuthUrl: env.MOCK_OPEN_BANKING_AUTH_URL,
    });
  } catch (error) {
    if (error instanceof MockInProductionError) throw error;
    return null;
  }
})();

/** Where a bank sends the customer back: the customer website's transfer page (BR-PI-05). */
const customerWebUrl = env.CUSTOMER_WEB_URL ?? 'http://localhost:3000';

function payByBankOrNothing() {
  if (!openBanking) return {};
  return {
    payment: {
      openBanking,
      returnUrl: (transferId: string) =>
        new URL(`/transfers/${encodeURIComponent(transferId)}`, customerWebUrl).toString(),
    },
  };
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

/** C6-02: the name enquiry port (mock only so far); without it adding a recipient answers 503. */
function nameEnquiryOrNothing() {
  try {
    return { nameEnquiry: nameEnquiryPort(env.CONNECTOR_MODE) };
  } catch (error) {
    if (error instanceof MockInProductionError) throw error;
    return {};
  }
}

// Without these (unit tests, contract generation) the routes that need them refuse requests or are absent.
const app = createApp({
  healthChecks: db ? [databaseHealthCheck(db)] : [],
  // P6-02: provider webhooks in, stored on the platform pool.
  ...(platformDb && openBanking ? { webhooks: { platformDb, sources: [openBanking] } } : {}),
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
          idempotency: createIdempotencyStore(db as unknown as Kysely<IdempotencyDb>),
        },
      }
    : {}),
  ...(db && verifyToken ? quotesOrNothing(db, { verifyToken }) : {}),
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
  // P22-04: Supabase Auth delivers its codes through these hooks (messaging ports).
  ...(db && env.AUTH_HOOK_SECRET && env.CONNECTOR_MODE ? authHooksOrNothing(db) : {}),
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
