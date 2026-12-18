// story: P22-05 · the demo reset and seed refuse anything but a local database.
import { describe, expect, it } from 'vitest';
import { checkEffectiveDatabaseUrls, checkLocalDatabaseUrl, parseEnvFile } from './local-db-guard';

const LOCAL = 'postgresql://postgres:postgres@127.0.0.1:56422/postgres';

describe('checkLocalDatabaseUrl', () => {
  it('accepts the local stack', () => {
    expect(checkLocalDatabaseUrl(LOCAL).ok).toBe(true);
    expect(checkLocalDatabaseUrl('postgresql://u:p@localhost:5432/db').ok).toBe(true);
    expect(checkLocalDatabaseUrl('postgres://u:p@[::1]:5432/db').ok).toBe(true);
    expect(
      checkLocalDatabaseUrl('postgresql://app_user.pooler-dev:x@127.0.0.1:56429/postgres').ok,
    ).toBe(true);
  });

  it.each([
    ['userinfo trick', 'postgresql://user:p@127.0.0.1@evil.com/db'],
    ['userinfo trick 2', 'postgresql://127.0.0.1:x@evil.com/db'],
    ['suffix host', 'postgresql://u:p@localhost.evil.com/db'],
    ['prefix host', 'postgresql://u:p@127.0.0.1.evil.com/db'],
    ['host in query', 'postgresql://u:p@127.0.0.1/db?host=remote.example'],
    ['hostaddr in query', 'postgresql://u:p@127.0.0.1/db?sslmode=require&hostaddr=203.0.113.9'],
    ['uppercase host key', 'postgresql://u:p@127.0.0.1/db?HOST=remote.example'],
    ['remote host', 'postgresql://postgres:secret@db.abcd.supabase.co:5432/postgres'],
    ['other local address', 'postgresql://u:p@0.0.0.0/db'],
    ['not postgres', 'http://127.0.0.1/db'],
    ['garbage', 'not a url'],
    ['empty', ''],
    ['blank', '   '],
  ])('refuses %s', (_name, value) => {
    expect(checkLocalDatabaseUrl(value).ok).toBe(false);
  });

  it('never repeats the URL or its password in the reason', () => {
    const bad = 'postgresql://user:hunter2@evil.example/db';
    const result = checkLocalDatabaseUrl(bad);
    expect(JSON.stringify(result)).not.toContain('hunter2');
    expect(JSON.stringify(result)).not.toContain('user:');
  });
});

describe('checkEffectiveDatabaseUrls', () => {
  const file = { DATABASE_URL_DIRECT: LOCAL, DATABASE_URL: LOCAL };

  it('passes when the file is local and the shell sets nothing', () => {
    expect(checkEffectiveDatabaseUrls({}, file).ok).toBe(true);
  });

  it('the shell environment wins over a local file', () => {
    const r = checkEffectiveDatabaseUrls(
      { DATABASE_URL_DIRECT: 'postgresql://u:p@db.example/x' },
      file,
    );
    expect(r.ok).toBe(false);
    expect(r.problems.join()).toContain('DATABASE_URL_DIRECT');
  });

  it('refuses a remote value in the file, and an empty shell value', () => {
    expect(
      checkEffectiveDatabaseUrls({}, { ...file, DATABASE_URL_PLATFORM: 'postgresql://a@x.com/d' })
        .ok,
    ).toBe(false);
    expect(checkEffectiveDatabaseUrls({ DATABASE_URL: '' }, file).ok).toBe(false);
  });

  it('requires DATABASE_URL_DIRECT', () => {
    expect(checkEffectiveDatabaseUrls({}, {}).ok).toBe(false);
  });
});

describe('parseEnvFile', () => {
  it('reads values, quotes and ignores comments', () => {
    expect(parseEnvFile('# c\nA=1\nB="two"\nexport C = three \n#D=4\n')).toEqual({
      A: '1',
      B: 'two',
      C: 'three',
    });
  });
});
