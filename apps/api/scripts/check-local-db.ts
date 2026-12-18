// story: P22-05 · `tsx scripts/check-local-db.ts [env file]`: exit 1 unless every database URL the seed
// and the API would really use (shell environment first, then the env file) is on this machine.
// Prints only the variable name and a fixed reason, never a URL.
import { existsSync, readFileSync } from 'node:fs';
import { checkEffectiveDatabaseUrls, parseEnvFile } from '../src/dev/local-db-guard';

const file = process.argv[2] ?? '.env.local';
const fileEnv = existsSync(file) ? parseEnvFile(readFileSync(file, 'utf8')) : {};
const { ok, problems } = checkEffectiveDatabaseUrls(process.env, fileEnv);
if (!ok) {
  for (const p of problems) console.error(`demo-reset: refusing: ${p}`);
  console.error('demo-reset: local databases only (localhost, 127.0.0.1 or [::1]).');
  process.exit(1);
}
console.log('demo-reset: database URLs checked, all local.');
