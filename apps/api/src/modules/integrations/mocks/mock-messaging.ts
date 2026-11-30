// story: P11-01, P22-04 · rule 9 · 19 · Offline email and SMS: nothing leaves the machine. Each message
// is appended as one JSON line to <dir>/email.jsonl or <dir>/sms.jsonl, where local developers and
// the e2e tests read sign-up codes. Used only with CONNECTOR_MODE=mock (local, CI, previews).
import { createHash } from 'node:crypto';
import { appendFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EmailMessage, EmailPort, SentMessage, SmsPort } from '../ports/messaging';

/** Where mock messages go unless MOCK_OUTBOX_DIR says otherwise (e2e/mock-outbox.ts reads the same). */
export const DEFAULT_MOCK_OUTBOX_DIR = join(tmpdir(), 'nexus-mock-outbox');

const E164 = /^\+[1-9]\d{6,14}$/;

async function record(dir: string, channel: 'email' | 'sms', entry: object): Promise<SentMessage> {
  const providerMessageId = `mock-${channel}-${createHash('sha256').update(JSON.stringify(entry)).digest('hex').slice(0, 16)}`;
  await mkdir(dir, { recursive: true });
  await appendFile(
    join(dir, `${channel}.jsonl`),
    `${JSON.stringify({ ...entry, providerMessageId, at: new Date().toISOString() })}\n`,
  );
  return { providerMessageId };
}

export function mockEmail(dir = DEFAULT_MOCK_OUTBOX_DIR): EmailPort {
  return {
    async send(msg: EmailMessage) {
      if (!msg.to.includes('@')) throw new Error('mock email: invalid recipient');
      return record(dir, 'email', msg);
    },
  };
}

export function mockSms(dir = DEFAULT_MOCK_OUTBOX_DIR): SmsPort {
  return {
    async send(to, body, senderId) {
      if (!E164.test(to)) throw new Error('mock sms: recipient is not E.164');
      // Alphanumeric sender rules (letters, digits, spaces; 1-11; one letter), or null = numeric.
      if (senderId !== null && !/^(?=.*[A-Za-z])[A-Za-z0-9 ]{1,11}$/.test(senderId)) {
        throw new Error('mock sms: invalid sender id');
      }
      return record(dir, 'sms', { to, body, senderId });
    },
  };
}
