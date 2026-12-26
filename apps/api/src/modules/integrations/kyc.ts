// story: P9-01 · rule 9 · EC-ST-14 · Which identity verification adapter the API uses. Only the
// offline mock exists until the provider is signed (12 §3), selected by an explicit
// CONNECTOR_MODE=mock, and refused in production (EC-ST-14, BR-INT-02).
import { MockInProductionError } from './messaging';
import { mockKyc } from './mocks/mock-kyc';
import type { KycPort } from './ports/kyc';

export interface KycPortConfig {
  readonly mockWebhookSecret: string | undefined;
}

export function kycPort(
  mode: string | undefined,
  config: KycPortConfig,
  deployment: string | undefined = process.env.VERCEL_ENV,
): KycPort {
  if (mode === 'mock') {
    if (deployment === 'production') throw new MockInProductionError();
    if (!config.mockWebhookSecret || config.mockWebhookSecret.length < 16) {
      throw new Error(
        'MOCK_KYC_WEBHOOK_SECRET (16+ characters, local value) is required in mock mode',
      );
    }
    return mockKyc({ webhookSecret: config.mockWebhookSecret });
  }
  throw new Error(`no live KYC adapter yet (CONNECTOR_MODE=${mode ?? 'unset'}); use mock`);
}
