// story: C2-01 · 11 §3.1 (GET /v1/public/legal/{type}) · 04a C2-01 AC1 · No sign-in: the legal
// document in force for the tenant of the hostname (its own version, else the platform's). The sign-up
// page shows the terms and privacy notice from here and sends back their ids as the ones accepted.
// GET /v1/public/signup-options (OQ-151) gives the sign-up page all it needs in one call: the
// countries a customer may live in (enabled sending countries, C2-01 AC1), both documents, and the
// limits the screens show (security.pwd and security.otp_resend_seconds, OQ-155).
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { AppError, settingDefault } from '@nexus/core';
import { withTenant, type Kysely } from '@nexus/db';
import { currentLegal, LEGAL_DOCUMENT_TYPES, legalInForce } from '../../modules/content';
import { corridorSourceCountries } from '../../modules/pricing';
import type { SettingsService } from '../../modules/platform-settings';
import { enabledCorridorIds, resolveHost } from '../../modules/tenancy';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';

export interface PublicLegalDeps {
  readonly db: Kysely<unknown>;
  /** Platform settings; without them the registry defaults apply. */
  readonly settings?: Pick<SettingsService, 'get'>;
}

async function numberSetting(
  deps: PublicLegalDeps,
  key: 'security.pwd' | 'security.otp_resend_seconds',
): Promise<number> {
  const value = await deps.settings?.get(key);
  return typeof value === 'number' ? value : settingDefault(key);
}

const hostHeaders = z.object({
  'x-tenant-host': z.string().max(260).optional().openapi({
    description: 'Hostname the customer is on; the customer website passes it (default: Host).',
  }),
});

const route = createRoute({
  method: 'get',
  path: '/v1/public/legal/{type}',
  tags: ['public'],
  summary: 'The legal document in force for the tenant of the given hostname',
  request: {
    params: z.object({ type: z.enum(LEGAL_DOCUMENT_TYPES) }),
    headers: hostHeaders,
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

const docRef = z.object({ id: z.uuid(), version: z.number().int(), bodyMd: z.string() });
const optionsRoute = createRoute({
  method: 'get',
  path: '/v1/public/signup-options',
  tags: ['public'],
  summary: 'What the sign-up page offers at the tenant of the given hostname',
  request: { headers: hostHeaders },
  responses: {
    200: {
      description: 'Countries a customer may live in, and the documents to accept',
      content: {
        'application/json': {
          schema: z
            .object({
              sendingCountries: z.array(z.string().length(2)),
              passwordMinLength: z.number().int(),
              resendSeconds: z.number().int(),
              terms: docRef,
              privacy: docRef,
            })
            .openapi('SignupOptions'),
        },
      },
    },
    404: {
      description: 'Unknown host',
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

  app.openapi(optionsRoute, async (c) => {
    if (!deps) throw new AppError('NOT_FOUND');
    const host = c.req.valid('header')['x-tenant-host'] ?? c.req.header('host') ?? '';
    const tenant = await resolveHost(deps.db, host);
    if (!tenant || tenant.status !== 'LIVE') throw new AppError('NOT_FOUND');
    const { countries, legal } = await withTenant(
      deps.db,
      { tenantId: tenant.tenantId, actorType: 'SYSTEM', actorId: null },
      async (trx) => ({
        countries: await corridorSourceCountries(trx, await enabledCorridorIds(trx)),
        legal: await currentLegal(trx, tenant.tenantId),
      }),
    );
    const ref = (d: typeof legal.terms) => ({ id: d.id, version: d.version, bodyMd: d.bodyMd });
    return c.json(
      {
        sendingCountries: countries,
        passwordMinLength: await numberSetting(deps, 'security.pwd'),
        resendSeconds: await numberSetting(deps, 'security.otp_resend_seconds'),
        terms: ref(legal.terms),
        privacy: ref(legal.privacy),
      },
      200,
    );
  });
}
