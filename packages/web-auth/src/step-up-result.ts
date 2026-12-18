// story: P1-03 · 11 §3 (STEP_UP_REQUIRED, /me/step-up/{id}/verify) · OQ-72, OQ-80
// What the websites make of the API's step-up answers. Plain functions with no React and no
// 'use client', so server code (the console's server actions) can call them too.

export type StepUpResult =
  | { readonly kind: 'ok'; readonly token: string }
  /** Wrong code; `remaining` tries left when the API said so. */
  | { readonly kind: 'wrong'; readonly remaining: number | null }
  /** Too many wrong codes, or the code ran out: a new one is needed. */
  | { readonly kind: 'dead' }
  | { readonly kind: 'error' };

/** Maps the API's answer to POST /v1/me/step-up/{id}/verify (status and JSON body) to a result. */
export function stepUpResultOf(status: number, body: unknown): StepUpResult {
  const data = (body ?? {}) as { token?: unknown; remainingAttempts?: unknown };
  if (status === 200 && typeof data.token === 'string') return { kind: 'ok', token: data.token };
  if (status === 400) {
    return {
      kind: 'wrong',
      remaining: typeof data.remainingAttempts === 'number' ? data.remainingAttempts : null,
    };
  }
  if (status === 404 || status === 429) return { kind: 'dead' };
  return { kind: 'error' };
}

/** The problem body of a 403 STEP_UP_REQUIRED: the challenge to answer, or null for any other. */
export function challengeOf(status: number, body: unknown): string | null {
  const data = (body ?? {}) as { code?: unknown; challengeId?: unknown };
  return status === 403 && data.code === 'STEP_UP_REQUIRED' && typeof data.challengeId === 'string'
    ? data.challengeId
    : null;
}
