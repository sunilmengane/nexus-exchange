// story: C2-01 review A4 · OQ-158 · Runs once when the website's server starts: it refuses to start
// without its secrets (lib/secrets.ts).
import { assertWebsiteSecrets } from './lib/secrets';

export function register(): void {
  if (process.env.NEXT_RUNTIME === 'nodejs') assertWebsiteSecrets(process.env);
}
