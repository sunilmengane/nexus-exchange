// story: C2-01 · 11 §3.1 (GET /v1/public/legal/{type}) · 04a C2-01 AC1 · No sign-in: the legal
// document in force for the tenant of the hostname (its own version, else the platform's). The sign-up
// page shows the terms and privacy notice from here and sends back their ids as the ones accepted.
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { AppError } from '@nexus/core';
import { withTenant, type Kysely } from '@nexus/db';
import { LEGAL_DOCUMENT_TYPES, legalInForce } from '../../modules/content';
import { resolveHost } from '../../modules/tenancy';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';

export interface PublicLegalDeps {
  readonly db: Kysely<unknown>;
}

const route = createRoute({
  method: 'get',
  path: '/v1/public/legal/{type}',
  tags: ['public'],
  summary: 'The legal document in force for the tenant of the given hostname',
  request: {
    params: z.object({ type: z.enum(LEGAL_DOCUMENT_TYPES) }),
    headers: z.object({
      'x-tenant-host': z.string().max(260).optional().openapi({
        description: 'Hostname the customer is on; the customer website passes it (default: Host).',
      }),
    }),
  },
  responses: {
    200: {
      description: 'The document in force',
      content: {
        'application/json': {
          schema: z
            .object({
              id: z.uuid(),
              type: z.enum(LEGAL_DOCUMENT_TYPES),
              version: z.number().int(),
              effectiveFrom: z.string(),
              bodyMd: z.string(),
            })
            .openapi('LegalDocument'),
        },
      },
    },
    404: {
      description: 'Unknown host, or no document of this type in force',
      content: { 'application/problem+json': { schema: problemSchema } },
    },
  },
});

export function registerPublicLegalRoutes(app: OpenAPIHono<AppEnv>, deps?: PublicLegalDeps) {
  app.openapi(route, async (c) => {
    if (!deps) throw new AppError('NOT_FOUND');
    const host = c.req.valid('header')['x-tenant-host'] ?? c.req.header('host') ?? '';
    const tenant = await resolveHost(deps.db, host);
    if (!tenant || tenant.status !== 'LIVE') throw new AppError('NOT_FOUND');
    const { type } = c.req.valid('param');
    const doc = await withTenant(
      deps.db,
      { tenantId: tenant.tenantId, actorType: 'SYSTEM', actorId: null },
      (trx) => legalInForce(trx, tenant.tenantId, type),
    );
    if (!doc) throw new AppError('NOT_FOUND');
    return c.json(
      {
        id: doc.id,
        type: doc.type,
        version: doc.version,
        effectiveFrom: doc.effectiveFrom.toISOString(),
        bodyMd: doc.bodyMd,
      },
      200,
    );
  });
}
