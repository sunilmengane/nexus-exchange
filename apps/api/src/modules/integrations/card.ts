// story: C8-02 · rule 9 · EC-ST-14 · Which card acquirer adapter the API uses. Only the offline mock
// exists until the acquirer is signed (OQ-39), selected by an explicit CONNECTOR_MODE=mock, and
// refused in production (EC-ST-14, BR-INT-02).
import { MockInProductionError } from './messaging';
import { mockCard } from './mocks/mock-card';
import type { CardPort } from './ports/card';

export interface CardPortConfig {
  readonly mockWebhookSecret: string | undefined;
  /** Base URL of the mock 3-D Secure challenge page (customer website). */
  readonly mockChallengeUrl: string | undefined;
}

export function cardPort(
  mode: string | undefined,
  config: CardPortConfig,
  deployment: string | undefined = process.env.VERCEL_ENV,
): CardPort {
  if (mode === 'mock') {
    if (deployment === 'production') throw new MockInProductionError();
    if (!config.mockWebhookSecret || config.mockWebhookSecret.length < 16) {
      throw new Error(
        'MOCK_CARD_WEBHOOK_SECRET (16+ characters, local value) is required in mock mode',
      );
    }
    return mockCard({
      webhookSecret: config.mockWebhookSecret,
      challengeUrl: config.mockChallengeUrl ?? 'http://localhost:3000/mock/card-challenge',
    });
  }
  throw new Error(
    `no live card acquirer adapter yet (CONNECTOR_MODE=${mode ?? 'unset'}); use mock`,
  );
}
