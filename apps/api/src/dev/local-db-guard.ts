// story: P22-05 · Guard for local-only tooling (demo reset, sample seed): a database URL may be used
// only if it points at this machine. Parsed with the WHATWG URL parser (what node and pg's callers
// agree on), never with a regex. The refusal reason never contains the URL (it holds a password).
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export type LocalUrlCheck = { ok: true } | { ok: false; reason: string };

export function checkLocalDatabaseUrl(value: string): LocalUrlCheck {
  if (value.trim() === '') return { ok: false, reason: 'empty value' };
  if (value !== value.trim()) return { ok: false, reason: 'surrounding whitespace' };
  // One "@" at most: a second one is how "user:pw@127.0.0.1@evil.example" hides the real host.
  if ((value.match(/@/g) ?? []).length > 1) return { ok: false, reason: 'more than one "@"' };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, reason: 'not a valid URL' };
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
    return { ok: false, reason: 'not a postgres URL' };
  }
  // libpq lets the query string override the host.
  for (const key of url.searchParams.keys()) {
    if (['host', 'hostaddr', 'service'].includes(key.toLowerCase())) {
      return { ok: false, reason: `query parameter "${key}" can redirect the connection` };
    }
  }
  if (!LOCAL_HOSTS.has(url.hostname)) {
    return { ok: false, reason: `host "${url.hostname}" is not this machine` };
  }
  return { ok: true };
}

/** `KEY=value` lines of an env file (no expansion, optional quotes), as Node's --env-file reads them. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2] ?? '';
    if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1);
    out[m[1] ?? ''] = v;
  }
  return out;
}

export const DATABASE_URL_NAMES = [
  'DATABASE_URL',
  'DATABASE_URL_DIRECT',
  'DATABASE_URL_PLATFORM',
] as const;

/**
 * The values the seed and the API will really use: the shell environment wins over the env file
 * (Node's --env-file never overrides a variable that is already set). Every one that is set must be
 * local, and DATABASE_URL_DIRECT must be set.
 */
export function checkEffectiveDatabaseUrls(
  env: Record<string, string | undefined>,
  fileEnv: Record<string, string>,
): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  for (const name of DATABASE_URL_NAMES) {
    const value = env[name] ?? fileEnv[name];
    if (value === undefined) {
      if (name === 'DATABASE_URL_DIRECT') problems.push(`${name} is not set`);
      continue;
    }
    const result = checkLocalDatabaseUrl(value);
    if (!result.ok) problems.push(`${name}: ${result.reason}`);
  }
  return { ok: problems.length === 0, problems };
}
