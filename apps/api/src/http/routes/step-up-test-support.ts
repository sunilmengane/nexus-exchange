// story: P1-03 · Test helpers for the 🔐 routes (integration tests only): a step-up service whose
// emails are kept in memory, and the client side of a step-up (read the code, verify, get the token).
import { createStepUp, type StepUpService } from '../../modules/identity';
import type { EmailMessage } from '../../modules/integrations';
import { STEP_UP_HEADER } from '../step-up';

type Db = Parameters<typeof createStepUp>[0]['db'];
type Requester = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };

export interface RecordedStepUp {
  readonly stepUp: StepUpService;
  /** Every step-up email sent so far, oldest first. */
  readonly sent: EmailMessage[];
}

/** A step-up service on `db` that records its emails instead of sending them. */
export function recordedStepUp(db: Db, now?: () => Date): RecordedStepUp {
  const sent: EmailMessage[] = [];
  const stepUp = createStepUp({
    db,
    // These suites run dozens of step-ups for one person inside the hour; the cap is tested in
    // step-up.integration.test.ts.
    settings: {
      get: (async (key: string) =>
        key === 'security.stepup_max_challenges_per_hour' ? 1000 : undefined) as never,
    },
    ...(now ? { now } : {}),
    email: {
      send: async (msg) => {
        sent.push(msg);
        return { providerMessageId: `test-${sent.length}` };
      },
    },
  });
  return { stepUp, sent };
}

export async function isStepUpRequired(res: Response): Promise<boolean> {
  if (res.status !== 403) return false;
  const body = (await res
    .clone()
    .json()
    .catch(() => null)) as { code?: string } | null;
  return body?.code === 'STEP_UP_REQUIRED';
}

/** The person's side of a step-up: reads the emailed code, verifies it, returns the token. */
export async function tokenFromRefusal(
  app: Requester,
  authorization: string,
  refused: Response,
  sent: readonly EmailMessage[],
): Promise<string> {
  const { challengeId } = (await refused.clone().json()) as { challengeId: string };
  const code = /action is (\d{6})\./.exec(sent.at(-1)?.text ?? '')?.[1] ?? '';
  const res = await app.request(`/v1/me/step-up/${challengeId}/verify`, {
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  if (res.status !== 200) throw new Error(`step-up verify answered ${res.status}`);
  return ((await res.json()) as { token: string }).token;
}

/**
 * Sends a request; when it is refused with STEP_UP_REQUIRED, completes the step-up and sends it once
 * more with the token (what the websites do). `send` takes the token to add, if any.
 */
export async function withStepUpRetry(
  app: Requester,
  authorization: string,
  sent: readonly EmailMessage[],
  send: (headers: Record<string, string>) => Response | Promise<Response>,
): Promise<Response> {
  const first = await send({});
  if (!(await isStepUpRequired(first))) return first;
  const token = await tokenFromRefusal(app, authorization, first, sent);
  return send({ [STEP_UP_HEADER]: token });
}
