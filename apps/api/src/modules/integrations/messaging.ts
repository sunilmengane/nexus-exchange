// story: P11-01, P22-04 · rule 9 · EC-ST-14 · 15 §2 · Which email and SMS adapters the API uses. Only
// the offline mocks exist yet, and only an explicit CONNECTOR_MODE=mock selects them; any other mode
// throws (the caller decides: the auth hooks are then left out and an error is logged). The mocks
// are refused outright in a production deployment, and that error stops the API (EC-ST-14).
import { DEFAULT_MOCK_OUTBOX_DIR, mockEmail, mockSms } from './mocks/mock-messaging';
import type { EmailPort, SmsPort } from './ports/messaging';

export interface MessagingPorts {
  readonly email: EmailPort;
  readonly sms: SmsPort;
}

/** EC-ST-14: a production deployment must never send through a mock. */
export class MockInProductionError extends Error {
  constructor() {
    super('mock messaging adapters refused in production (EC-ST-14)');
    this.name = 'MockInProductionError';
  }
}

export function messagingPorts(
  mode: string | undefined,
  mockOutboxDir: string = DEFAULT_MOCK_OUTBOX_DIR,
  deployment: string | undefined = process.env.VERCEL_ENV,
): MessagingPorts {
  if (mode === 'mock') {
    if (deployment === 'production') throw new MockInProductionError();
    return { email: mockEmail(mockOutboxDir), sms: mockSms(mockOutboxDir) };
  }
  throw new Error(`no live messaging adapters yet (CONNECTOR_MODE=${mode ?? 'unset'}); use mock`);
}
