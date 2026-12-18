// story: P1-03 · 11 §3 · The optional header every 🔐 route accepts, for the OpenAPI contract.
import { z } from '@hono/zod-openapi';

export const STEP_UP_HEADER_SCHEMA = {
  'x-step-up-token': z.string().max(128).optional().openapi({
    description:
      'Token from POST /v1/me/step-up/{challengeId}/verify, after a 403 STEP_UP_REQUIRED. Works once, for this action and person only.',
  }),
};
