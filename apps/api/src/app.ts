// story: P19-02 · 08 §3–4 · 11 §1, §4 · The Hono app: request context first, then routes; every
// failure leaves as an RFC 7807 problem. Validation failures (zod) become VALIDATION_FAILED with
// field paths. Built by a factory so tests and the contract generator get the same app.
import { AppError } from '@nexus/core';
import { OpenAPIHono } from '@hono/zod-openapi';
import { requestContext, type AppEnv } from './http/context';
import { logUnexpected, problem, problemSchema, toAppError } from './http/problem';
import { registerAuthHookRoutes, type AuthHookDeps } from './http/routes/auth-hooks';
import { registerWebhookRoutes, type WebhookRouteDeps } from './http/routes/webhooks';
import { registerHealthRoutes, type HealthCheck } from './http/routes/health';
import { registerCustomerAccountRoutes, type AccountRouteDeps } from './http/routes/me-account';
import { registerCustomerSessionRoutes } from './http/routes/me-sessions';
import { registerCustomerCardRoutes, type CardRouteDeps } from './http/routes/customer-cards';
import { registerCustomerQuoteRoutes, type QuoteRouteDeps } from './http/routes/customer-quotes';
import {
  registerAddRecipientRoutes,
  registerCustomerRecipientRoutes,
  type CustomerRouteDeps,
} from './http/routes/customer-recipients';
import {
  registerCustomerTransferRoutes,
  type TransferRouteDeps,
} from './http/routes/customer-transfers';
import { registerCustomerWalletRoutes, type WalletRouteDeps } from './http/routes/customer-wallets';
import {
  registerCustomerStatementRoutes,
  type StatementRouteDeps,
} from './http/routes/customer-statements';
import { registerCustomerBusinessRoutes } from './http/routes/customer-business';
import { registerCustomerKycRoutes } from './http/routes/customer-kyc';
import { registerCustomerBusinessStepRoutes } from './http/routes/customer-business-steps';
import { registerMockStorageRoutes } from './http/routes/mock-storage';
import { registerCustomerLoginRoute, type CustomerLoginDeps } from './http/routes/me-login';
import {
  registerPasswordResetRoutes,
  type PasswordResetRouteDeps,
} from './http/routes/me-password-reset';
import { registerSignupRoutes, type SignupRouteDeps } from './http/routes/me-signup';
import { registerPublicLegalRoutes, type PublicLegalDeps } from './http/routes/public-legal';
import { registerStepUpRoutes, type StepUpRouteDeps } from './http/routes/step-up';
import { registerMockCardRoutes, type MockCardRouteDeps } from './http/routes/mock-card';
import { registerMockKycRoutes, type MockKycRouteDeps } from './http/routes/mock-kyc';
import { registerTenantCustomerRoutes, type TenantRouteDeps } from './http/routes/tenant-customers';
import { registerTenantTransferRoutes } from './http/routes/tenant-transfers';
import {
  registerPlatformComplianceRoutes,
  type PlatformRouteDeps,
} from './http/platform/compliance';
import { registerJobRoutes, type WorkerDeps } from './worker/routes';
import { registerPlatformReconRoutes, type ReconPlatformRouteDeps } from './http/platform/recon';
import {
  registerPlatformKycReviewRoutes,
  type PlatformKycRouteDeps,
} from './http/platform/kyc-review';
import {
  registerTenantKycReviewRoutes,
  type TenantKycRouteDeps,
} from './http/routes/tenant-kyc-review';

export interface AppDeps {
  /** OQ-148: the customer website's shared secret; with it, X-Client-IP is the caller's address. */
  bffSecret?: string;
  /** Dependency checks for /health/deep (database from P22-02, then queues and rates). */
  healthChecks?: readonly HealthCheck[];
  /** Test seam for RequestContext.receivedAt. */
  now?: () => Date;
  /** /v1/tenant/* (T2-01): auth, the app_user pool and the field-encryption keyring. Without it the
   *  routes still exist (and are in the contract) but refuse every request with 401. */
  tenant?: TenantRouteDeps;
  /** POST /v1/customer/quotes/indicative (P5-02); without it the route refuses every request with 401. */
  quotes?: QuoteRouteDeps;
  /** POST /v1/customer/transfers and /{id}/cancel (C7-07); without it every request is refused with 401. */
  transfers?: TransferRouteDeps;
  /** /v1/customer/cards* (C8-02); without it every request is refused with 401. */
  cards?: CardRouteDeps;
  /** Dev/UAT only: the mock card acquirer's hosted fields and 3-D Secure page (C8-02, 12 §6). */
  mockCard?: MockCardRouteDeps;
  /** P9-01: the mock ID provider's "complete" call (mock mode only). */
  mockKyc?: MockKycRouteDeps;
  /** /v1/customer/* (C6-01): auth, the app_user pool and the keyring. Without it the routes still
   *  exist (and are in the contract) but refuse every request with 401. */
  customer?: CustomerRouteDeps;
  /** GET /v1/me/profile and /v1/me/limits (C11-01), and /v1/me/sessions (C2-06); without it they
   *  refuse every request with 401. */
  account?: AccountRouteDeps;
  /** /v1/customer/wallets (C9-01); without it the routes refuse every request with 401. */
  wallet?: WalletRouteDeps;
  /** GET /v1/customer/statements (C9-05, C12-01); without it the route refuses every request with 401. */
  statements?: StatementRouteDeps;
  /** POST /v1/me/login (C2-03); without it the route refuses every request with 401. */
  customerLogin?: CustomerLoginDeps;
  /** POST /v1/me/signup, /v1/me/verify-otp, /v1/me/otp/resend (C2-01); without it they answer 503. */
  signup?: SignupRouteDeps;
  /** GET /v1/public/legal/{type} (C2-01); without it every type is 404. */
  publicLegal?: PublicLegalDeps;
  /** POST /v1/me/password-reset* (C2-05); without it the request answers 202 and does nothing. */
  passwordReset?: PasswordResetRouteDeps;
  /** POST /v1/me/step-up/{challengeId}/verify (P1-03); without it the route refuses every request with 401. */
  stepUp?: StepUpRouteDeps;
  /** Supabase Auth Send Email / Send SMS hooks (P22-04); without them both answer 401. */
  authHooks?: AuthHookDeps;
  /** POST /v1/webhooks/{provider} (P6-02); without it every provider is unknown (404). */
  webhooks?: WebhookRouteDeps;
  /** /v1/platform/compliance/* (P8-03): the MLRO's cases; without it every request is refused with 401. */
  platform?: PlatformRouteDeps;
  /** /v1/platform/recon/* (P13-01, P13-02): platform staff auth, the app_platform pool and the bank
   *  feed. Without it the routes still exist (and are in the contract) but refuse every request with 401.
   *  Its own field (I-5): other platform route groups (compliance) get theirs, never this one. */
  platformRecon?: ReconPlatformRouteDeps;
  /** T4-01: the tenant first line's KYC review queue (/v1/tenant/compliance/kyc; auth from `tenant`). */
  tenantKyc?: TenantKycRouteDeps;
  /** T4-01: the MLRO's KYC review queue (/v1/platform/compliance/kyc, its own auth). */
  platformKyc?: PlatformKycRouteDeps;
  /** /internal/jobs/* (P22-03); left out when the platform pool or job secrets are not configured. */
  worker?: WorkerDeps;
}

export const API_INFO = {
  title: 'Nexus Exchange API',
  version: '1.0.0',
  description:
    'Generated from the route definitions in apps/api (11). Do not edit the generated document.',
} as const;

export function createApp(deps: AppDeps = {}) {
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result) => {
      if (!result.success) {
        throw new AppError('VALIDATION_FAILED', {
          fields: result.error.issues.map((issue) => ({
            path: issue.path.map(String).join('.'),
            code: issue.code.toUpperCase(),
          })),
        });
      }
    },
  });

  app.use('*', requestContext(deps.now, deps.bffSecret));
  app.openAPIRegistry.register('Problem', problemSchema);
  app.openAPIRegistry.registerComponent('securitySchemes', 'bearer', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
    description: 'Supabase access token; staff need two-step sign-in (AAL2).',
  });

  registerHealthRoutes(app, deps.healthChecks ?? []);
  registerTenantCustomerRoutes(app, deps.tenant);
  registerTenantTransferRoutes(app, deps.tenant);
  registerPlatformComplianceRoutes(app, deps.platform);
  registerPlatformKycReviewRoutes(app, deps.platformKyc);
  registerTenantKycReviewRoutes(app, deps.tenantKyc);
  registerCustomerRecipientRoutes(app, deps.customer);
  registerAddRecipientRoutes(app, deps.customer);
  registerCustomerWalletRoutes(app, deps.wallet);
  registerCustomerStatementRoutes(app, deps.statements);
  registerCustomerBusinessRoutes(app, deps.customer);
  registerCustomerBusinessStepRoutes(app, deps.customer);
  registerCustomerKycRoutes(app, deps.customer);
  // Mock file storage (CONNECTOR_MODE=mock only): plain routes, outside the public contract.
  if (deps.customer?.documents) registerMockStorageRoutes(app, deps.customer.documents.storage);
  registerCustomerLoginRoute(app, deps.customerLogin);
  registerSignupRoutes(app, deps.signup);
  registerPublicLegalRoutes(app, deps.publicLegal);
  registerPasswordResetRoutes(app, deps.passwordReset);
  registerStepUpRoutes(app, deps.stepUp);
  registerCustomerAccountRoutes(app, deps.account);
  registerCustomerSessionRoutes(app, deps.account);
  registerCustomerQuoteRoutes(app, deps.quotes);
  registerCustomerTransferRoutes(app, deps.transfers);
  registerCustomerCardRoutes(app, deps.cards);
  registerPlatformReconRoutes(app, deps.platformRecon);
  registerAuthHookRoutes(app, deps.authHooks);
  registerWebhookRoutes(app, deps.webhooks);
  // Plain routes, not OpenAPI ones: internal endpoints stay out of the public contract (11).
  if (deps.worker) registerJobRoutes(app, deps.worker);
  if (deps.mockCard) registerMockCardRoutes(app, deps.mockCard);
  if (deps.mockKyc) registerMockKycRoutes(app, deps.mockKyc);

  app.notFound((c) => problem(c, new AppError('NOT_FOUND')));
  app.onError((error, c) => {
    const known = toAppError(error);
    if (known) return problem(c, known);
    logUnexpected(c.get('ctx').requestId, error);
    return problem(c, new AppError('INTERNAL_ERROR'));
  });

  return app;
}

export type App = ReturnType<typeof createApp>;

/** The OpenAPI 3.1 document for an app (packages/api-contract is generated from this). */
export function openApiDocument(app: App) {
  return app.getOpenAPI31Document({ openapi: '3.1.0', info: API_INFO });
}
