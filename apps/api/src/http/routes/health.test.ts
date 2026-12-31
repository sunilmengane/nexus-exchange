// story: P19-02 · 15 §7 (health) · 34 G-1 (contract) · rule 11
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, openApiDocument } from '../../app';
import type { HealthCheck } from './health';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const json = async (res: Response) => (await res.json()) as Record<string, unknown>;

describe('health (15 §7)', () => {
  const check = (name: string, run: HealthCheck['run']): HealthCheck => ({ name, run });

  it('/health answers ok', async () => {
    const res = await createApp().request('/health');
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ status: 'ok' });
  });

  it('/health/deep is 200 when every check passes', async () => {
    const app = createApp({ healthChecks: [check('database', async () => undefined)] });
    const res = await app.request('/health/deep');
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ status: 'ok', checks: [{ name: 'database', status: 'ok' }] });
  });

  it('/health/deep is 503 naming the failed check, without its error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = createApp({
      healthChecks: [
        check('database', async () => undefined),
        check('queues', async () => {
          throw new Error('connection string postgres://secret@host');
        }),
      ],
    });
    const res = await app.request('/health/deep');
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      status: 'fail',
      checks: [
        { name: 'database', status: 'ok' },
        { name: 'queues', status: 'fail' },
      ],
    });
    expect(text).not.toContain('secret');
  });

  it('a check that overruns its time limit fails and is told to stop', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let aborted = false;
    const app = createApp({
      healthChecks: [
        check(
          'rates',
          (signal) =>
            new Promise<void>(() => {
              signal.addEventListener('abort', () => {
                aborted = true;
              });
            }),
        ),
      ],
    });
    const pending = app.request('/health/deep');
    await vi.advanceTimersByTimeAsync(2_000);
    const res = await pending;
    vi.useRealTimers();
    expect(res.status).toBe(503);
    expect(aborted).toBe(true);
  });
});

describe('OpenAPI contract (P19-02)', () => {
  it('documents the health routes and the Problem schema as OpenAPI 3.1', () => {
    const doc = openApiDocument(createApp());
    expect(doc.openapi).toBe('3.1.0');
    expect(Object.keys(doc.paths ?? {})).toEqual([
      '/health',
      '/health/deep',
      '/v1/tenant/customers',
      '/v1/tenant/customers/counts',
      '/v1/tenant/customers/{id}',
      '/v1/tenant/transfers',
      '/v1/tenant/transfers/counts',
      '/v1/tenant/transfers/{id}',
      '/v1/tenant/transfers/{id}/release',
      '/v1/tenant/transfers/{id}/actions/escalate',
      '/v1/tenant/transfers/{id}/refund',
      '/v1/tenant/transfers/{id}/actions/{action}',
      '/v1/platform/compliance/cases',
      '/v1/platform/compliance/cases/{id}',
      '/v1/platform/compliance/cases/{id}/assign',
      '/v1/platform/compliance/cases/{id}/decision',
      '/v1/platform/compliance/cases/{id}/rescreen',
      '/v1/platform/compliance/kyc',
      '/v1/platform/compliance/kyc/{id}',
      '/v1/platform/compliance/kyc/{id}/decision',
      '/v1/platform/compliance/kyc/{id}/documents/{documentId}/view',
      '/v1/tenant/compliance/kyc',
      '/v1/tenant/compliance/kyc/{id}',
      '/v1/tenant/compliance/kyc/{id}/decision',
      '/v1/tenant/compliance/kyc/{id}/documents/{documentId}/view',
      '/v1/customer/recipients',
      '/v1/customer/banks',
      '/v1/customer/recipients/name-enquiry',
      '/v1/customer/wallets',
      '/v1/customer/wallets/{ccy}/transactions',
      '/v1/me/wallet/limits',
      '/v1/customer/wallets/{ccy}/top-ups',
      '/v1/me/wallet/pay',
      '/v1/customer/statements',
      '/v1/customer/businesses',
      '/v1/customer/business/registry-search',
      '/v1/customer/business',
      '/v1/me/business/{businessId}/application',
      '/v1/me/business/{businessId}/details',
      '/v1/me/business/{businessId}/people',
      '/v1/me/business/{businessId}/people/{personId}',
      '/v1/me/business/{businessId}/people/{personId}/invite',
      '/v1/me/business/{businessId}/documents',
      '/v1/me/business/{businessId}/documents/{documentId}/complete',
      '/v1/me/business/{businessId}/submit',
      '/v1/me/business/{businessId}/todos',
      '/v1/customer/kyc',
      '/v1/customer/kyc/steps/personal',
      '/v1/customer/kyc/steps/address',
      '/v1/customer/kyc/steps/purpose',
      '/v1/customer/kyc/sdk-token',
      '/v1/customer/kyc/submit',
      '/v1/customer/kyc/tasks',
      '/v1/customer/kyc/tasks/{id}/documents',
      '/v1/customer/kyc/tasks/{id}/documents/{documentId}/complete',
      '/v1/customer/kyc/upgrade-requests',
      '/v1/me/login',
      '/v1/me/signup',
      '/v1/me/verify-otp',
      '/v1/me/otp/resend',
      '/v1/public/legal/{type}',
      '/v1/public/signup-options',
      '/v1/me/password-reset',
      '/v1/me/password-reset/code',
      '/v1/me/password-reset/complete',
      '/v1/me/step-up/{challengeId}/verify',
      '/v1/me/profile',
      '/v1/me/limits',
      '/v1/me/sessions',
      '/v1/me/sessions/{id}',
      '/v1/customer/quotes/indicative',
      '/v1/customer/transfers',
      '/v1/customer/transfers/{id}',
      '/v1/customer/transfers/{id}/receipt',
      '/v1/customer/transfers/{id}/cancel',
      '/v1/customer/transfers/{id}/payment',
      '/v1/customer/transfers/{id}/requote',
      '/v1/customer/transfers/{id}/requote/accept',
      '/v1/customer/transfers/{id}/requote/refund',
      '/v1/customer/transfers/{id}/refund-choice',
      '/v1/customer/transfers/{id}/correction-recipients',
      '/v1/customer/cards/config',
      '/v1/customer/cards',
      '/v1/customer/cards/{id}',
      '/v1/platform/recon/breaks',
      '/v1/platform/recon/imports',
      '/v1/platform/recon/breaks/{id}/post-to-suspense',
    ]);
    expect(doc.components?.securitySchemes).toHaveProperty('bearer');
    expect(doc.components?.schemas).toHaveProperty('Problem');
    // C11-01: the timeline can only carry customer labels (rule 12), and the contract lists them.
    const detail = JSON.stringify(doc.components?.schemas?.CustomerTransferDetail);
    expect(detail).toContain('"enum":["draft","awaitingApproval"');
  });
});
