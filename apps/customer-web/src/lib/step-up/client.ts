'use client';
// story: P1-03 · OQ-72 · Browser call that checks the emailed step-up code through the website's own
// route. The result is what the code entry step shows (@nexus/web-auth/step-up).
import { stepUpResultOf, type StepUpResult } from '@nexus/web-auth/step-up-result';

export async function verifyStepUpCode(challengeId: string, code: string): Promise<StepUpResult> {
  const res = await fetch(`/api/step-up/${encodeURIComponent(challengeId)}/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  return stepUpResultOf(res.status, await res.json().catch(() => null));
}
