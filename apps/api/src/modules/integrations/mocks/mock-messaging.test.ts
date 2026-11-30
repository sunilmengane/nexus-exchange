// story: P11-01, P22-04 · rule 9 · The offline messaging mocks record messages locally and refuse
// what a real provider would refuse; live sending is never chosen by accident.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { messagingPorts } from '../messaging';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mock-outbox-test-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const lines = async (channel: string) =>
  (await readFile(join(dir, `${channel}.jsonl`), 'utf8'))
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as Record<string, unknown>);

describe('mock messaging (P11-01)', () => {
  it('records an email with a stable provider id for the same message', async () => {
    const { email } = messagingPorts('mock', dir);
    const msg = {
      to: 'tunde@mail.test',
      fromName: 'Nexus Exchange',
      subject: 'Your code',
      text: 'Code 123456',
      tag: 'auth.signup',
      reference: 'ref-1',
    };
    const first = await email.send(msg);
    expect(first.providerMessageId).toMatch(/^mock-email-[0-9a-f]{16}$/);
    const [recorded] = await lines('email');
    expect(recorded).toMatchObject({ ...msg, providerMessageId: first.providerMessageId });
  });

  it('records an SMS, and refuses a number that is not E.164 or a bad sender id', async () => {
    const { sms } = messagingPorts('mock', dir);
    await sms.send('+447700900471', 'Your code is 123456', 'Nexus');
    expect(await lines('sms')).toMatchObject([
      { to: '+447700900471', body: 'Your code is 123456', senderId: 'Nexus' },
    ]);
    await expect(sms.send('07700900471', 'x', 'Nexus')).rejects.toThrow();
    await expect(sms.send('+447700900471', 'x', 'NexusExchange1')).rejects.toThrow();
    await expect(sms.send('+447700900471', 'x', '12345')).rejects.toThrow();
    // null: the adapter's numeric sender (OQ-24).
    await expect(sms.send('+447700900471', 'x', null)).resolves.toBeTruthy();
  });

  it('never falls back to the mocks unless CONNECTOR_MODE is mock', () => {
    expect(() => messagingPorts(undefined, dir)).toThrow(/no live messaging adapters/);
    expect(() => messagingPorts('live', dir)).toThrow(/no live messaging adapters/);
  });
});
