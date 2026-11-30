// story: P11-01, P22-04 · rule 9 · The offline messaging mocks record messages locally and refuse
// what a real provider would refuse; live sending is never chosen by accident.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MockInProductionError, messagingPorts } from '../messaging';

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
    const text = (to: string, senderId: string | null, reference = 'ref-s1') =>
      sms.send({ to, text: 'Your code is 123456', senderId, reference });
    const first = await text('+447700900471', 'Nexus');
    expect(await lines('sms')).toMatchObject([
      { to: '+447700900471', text: 'Your code is 123456', senderId: 'Nexus', reference: 'ref-s1' },
    ]);
    await expect(text('07700900471', 'Nexus')).rejects.toThrow();
    await expect(text('+447700900471', 'NexusExchange1')).rejects.toThrow();
    await expect(text('+447700900471', '12345')).rejects.toThrow();
    // null: the adapter's numeric sender (OQ-24).
    await expect(text('+447700900471', null)).resolves.toBeTruthy();
    // A resend (new reference) is a new message, as a real provider would say.
    expect((await text('+447700900471', 'Nexus', 'ref-s2')).providerMessageId).not.toBe(
      first.providerMessageId,
    );
  });

  it('refuses email addresses and header text a provider would refuse', async () => {
    const { email } = messagingPorts('mock', dir);
    const base = {
      to: 'tunde@mail.test',
      fromName: 'Brand',
      subject: 'Your code',
      text: 'x',
      tag: 'auth.recovery',
      reference: 'r',
    };
    for (const to of ['@', 'tunde@', 'a b@mail.test', 'tunde@mail']) {
      await expect(email.send({ ...base, to })).rejects.toThrow(/invalid recipient/);
    }
    await expect(email.send({ ...base, subject: 'a\nBcc: x@y.test' })).rejects.toThrow();
  });

  it('EC-ST-14: a production deployment never gets the mocks', () => {
    expect(() => messagingPorts('mock', dir, 'production')).toThrow(MockInProductionError);
    expect(() => messagingPorts('mock', dir, 'preview')).not.toThrow();
  });

  it('never falls back to the mocks unless CONNECTOR_MODE is mock', () => {
    expect(() => messagingPorts(undefined, dir)).toThrow(/no live messaging adapters/);
    expect(() => messagingPorts('live', dir)).toThrow(/no live messaging adapters/);
  });
});
