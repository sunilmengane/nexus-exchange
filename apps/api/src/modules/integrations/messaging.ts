// story: P11-01, P22-04 · rule 9 · Which email and SMS adapters the API uses. Only the offline mocks
// exist yet, and only an explicit CONNECTOR_MODE=mock selects them: any other mode fails at start-up
// rather than pretending to send (live Postmark / Twilio / Termii adapters come with their stories).
import { DEFAULT_MOCK_OUTBOX_DIR, mockEmail, mockSms } from './mocks/mock-messaging';
import type { EmailPort, SmsPort } from './ports/messaging';

export interface MessagingPorts {
  readonly email: EmailPort;
  readonly sms: SmsPort;
}

export function messagingPorts(
  mode: string | undefined,
  mockOutboxDir: string = DEFAULT_MOCK_OUTBOX_DIR,
): MessagingPorts {
  if (mode === 'mock') return { email: mockEmail(mockOutboxDir), sms: mockSms(mockOutboxDir) };
  throw new Error(`no live messaging adapters yet (CONNECTOR_MODE=${mode ?? 'unset'}); use mock`);
}
