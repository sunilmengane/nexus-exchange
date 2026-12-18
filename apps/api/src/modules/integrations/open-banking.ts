// story: C8-01 · rule 9 · EC-ST-14 · Which pay-by-bank adapter the API uses. Only the offline mock
// exists until TrueLayer is live (12 §3), selected by an explicit CONNECTOR_MODE=mock, and refused
// in production (EC-ST-14, BR-INT-02).
import { MockInProductionError } from './messaging';
import { mockOpenBanking } from './mocks/mock-open-banking';
import type { OpenBankingPort } from './ports/open-banking';

export interface OpenBankingPortConfig {
  readonly mockWebhookSecret: string | undefined;
  /** Base URL of the mock bank approval page (customer website). */
  readonly mockAuthUrl: string | undefined;
}

export function openBankingPort(
  mode: string | undefined,
  config: OpenBankingPortConfig,
  deployment: string | undefined = process.env.VERCEL_ENV,
): OpenBankingPort {
  if (mode === 'mock') {
    if (deployment === 'production') throw new MockInProductionError();
    if (!config.mockWebhookSecret || config.mockWebhookSecret.length < 16) {
      throw new Error(
        'MOCK_OPEN_BANKING_WEBHOOK_SECRET (16+ characters, local value) is required in mock mode',
      );
    }
    return mockOpenBanking({
      webhookSecret: config.mockWebhookSecret,
      authUrl: config.mockAuthUrl ?? 'http://localhost:3000/mock/open-banking',
    });
  }
  throw new Error(`no live open banking adapter yet (CONNECTOR_MODE=${mode ?? 'unset'}); use mock`);
}
