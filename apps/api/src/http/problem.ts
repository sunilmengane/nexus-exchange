// story: P19-02 · 11 §4 · RFC 7807 problem responses. Every error the API returns has this shape:
// { type, title, status, code, detail?, requestId, fields? } plus the code's documented extras.
// Unknown errors become INTERNAL_ERROR with no detail: the cause goes to the log with the request id,
// never to the client (rule 11: no internals, secrets or PII in responses).
import { AppError, ERRORS, type ErrorCode } from '@nexus/core';
import { z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppEnv } from './context';

export const PROBLEM_TYPE_BASE = 'https://errors.nexus/';

export const problemSchema = z
  .object({
    type: z.string().openapi({ example: `${PROBLEM_TYPE_BASE}VALIDATION_FAILED` }),
    title: z.string(),
    status: z.number().int(),
    code: z.string().openapi({ example: 'VALIDATION_FAILED' }),
    detail: z.string().optional(),
    requestId: z.string(),
    fields: z.array(z.object({ path: z.string(), code: z.string() })).optional(),
  })
  .openapi('Problem');

/** Maps framework HTTP errors (e.g. malformed JSON) onto our codes. */
const FROM_HTTP_STATUS: Partial<Record<number, ErrorCode>> = {
  400: 'VALIDATION_FAILED',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
};

export function toAppError(error: unknown): AppError | null {
  if (error instanceof AppError) return error;
  if (error instanceof HTTPException) {
    const code = FROM_HTTP_STATUS[error.status];
    return code ? new AppError(code) : null;
  }
  return null;
}

export function problem(c: Context<AppEnv>, error: AppError) {
  const { title } = ERRORS[error.code];
  const body = {
    ...error.extra,
    type: `${PROBLEM_TYPE_BASE}${error.code}`,
    title,
    status: error.status,
    code: error.code,
    ...(error.detail === undefined ? {} : { detail: error.detail }),
    requestId: c.get('ctx').requestId,
    ...(error.fields === undefined ? {} : { fields: error.fields }),
  };
  return c.body(JSON.stringify(body), error.status as ContentfulStatusCode, {
    'Content-Type': 'application/problem+json',
  });
}

/**
 * One structured line per unexpected error. The message is left out because it can carry request
 * data; the error name and stack frames say where it happened, the request id ties it to the call.
 */
export function logUnexpected(requestId: string, error: unknown): void {
  const name = error instanceof Error ? error.name : typeof error;
  const frames =
    error instanceof Error && error.stack ? error.stack.split('\n').slice(1, 6).join('\n') : '';
  console.error(
    JSON.stringify({ level: 'error', msg: 'unexpected error', requestId, name, frames }),
  );
}
