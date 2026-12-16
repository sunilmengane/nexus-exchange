// story: C4-03, C4-04, C4-05, C4-11, C4-12, C4-13 · screens B02, B03, B04 · 11 §3 (/me/business/{id}) ·
// BR-KYB-07, BR-KYB-09, BR-KYB-10, BR-KYB-11 · rules 4, 5, 9, 11, 12 · The application's steps after the
// company: directors and owners with their own verification links (B02), documents with instant checks
// and a virus scan (B03), submitting, and the reviewer's to-dos (B04). Same guard and acting-for rules as
// customer-business.ts; only the owner or an admin changes anything.
import { AppError, customerDocumentView, customerKybView, londonDate } from '@nexus/core';
import { withTenant } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  actingFor,
  addPerson,
  assertApplicationEditable as assertEditable,
  businessChecklist,
  businessTodos,
  invitePerson,
  removePerson,
  submitApplication,
  updatePerson,
  type BizRole,
} from '../../modules/customers';
import { completeUpload, requestUpload } from '../../modules/documents';
import { tenantContextOf } from '../auth';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';
import type { CustomerRouteDeps } from './customer-recipients';

const problems = (codes: Record<number, string>) =>
  Object.fromEntries(
    Object.entries(codes).map(([status, description]) => [
      status,
      { description, content: { 'application/problem+json': { schema: problemSchema } } },
    ]),
  );

const common = {
  401: 'Not signed in',
  403: 'Not a customer, or a role that cannot do this',
  404: 'No such business (or person, or document) for this person',
};
const EDIT: readonly BizRole[] = ['OWNER', 'ADMIN'];
const READ: readonly BizRole[] = ['OWNER', 'ADMIN', 'MAKER', 'APPROVER', 'VIEWER'];

const business = z.object({ businessId: z.uuid() });
const person = business.extend({ personId: z.uuid() });
const document = business.extend({ documentId: z.uuid() });
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const pct = z
  .string()
  .regex(/^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/)
  .openapi({ description: 'Ownership in percent, up to 2 decimals' });
const name = z.string().trim().min(1).max(60);
const email = z.email().max(200);

const route = <M extends 'get' | 'post' | 'patch' | 'delete'>(
  method: M,
  path: string,
  summary: string,
) => ({ method, path, summary, tags: ['customer'], security: [{ bearer: [] }] });

const addPersonRoute = createRoute({
  ...route(
    'post',
    '/v1/me/business/{businessId}/people',
    'Add an owner of 25% or more (B02, C4-03)',
  ),
  request: {
    params: business,
    body: {
      content: {
        'application/json': {
          schema: z.object({
            firstName: name,
            lastName: name,
            email: email.nullable(),
            nationality: z
              .string()
              .regex(/^[A-Z]{2}$/)
              .nullable(),
            ownershipPct: pct,
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: 'Added',
      content: { 'application/json': { schema: z.object({ id: z.uuid() }) } },
    },
    ...problems({
      ...common,
      400: 'Invalid request',
      409: 'The application can no longer be changed',
    }),
  },
});

const updatePersonRoute = createRoute({
  ...route(
    'patch',
    '/v1/me/business/{businessId}/people/{personId}',
    'Email for the link, or ownership of an added owner (B02)',
  ),
  request: {
    params: person,
    body: {
      content: {
        'application/json': {
          schema: z.object({ email: email.nullable().optional(), ownershipPct: pct.optional() }),
        },
      },
    },
  },
  responses: {
    204: { description: 'Saved' },
    ...problems({
      ...common,
      400: 'Invalid request (ownershipPct of a registry person: FROM_REGISTRY)',
      409: 'The application can no longer be changed, or the person is already verified',
    }),
  },
});

const removePersonRoute = createRoute({
  ...route(
    'delete',
    '/v1/me/business/{businessId}/people/{personId}',
    'Remove an owner the business added (B02)',
  ),
  request: { params: person },
  responses: {
    204: { description: 'Removed' },
    ...problems({ ...common, 409: 'The application can no longer be changed' }),
  },
});

const inviteRoute = createRoute({
  ...route(
    'post',
    '/v1/me/business/{businessId}/people/{personId}/invite',
    'Send (or resend) the person their own ID link (B02, BR-KYB-09)',
  ),
  request: { params: person },
  responses: {
    202: { description: 'Sent' },
    ...problems({
      ...common,
      400: 'The person has no email yet (email: REQUIRED)',
      409: 'Already verified, or the application can no longer be changed',
      429: 'Sent less than 10 minutes ago',
      503: 'PROVIDER_UNAVAILABLE',
    }),
  },
});

const docStatus = z.object({
  label: z.enum(['checking', 'received', 'accepted', 'needsNewFile', 'expired']),
  tone: z.enum(['success', 'info', 'warning', 'neutral']),
  provided: z.boolean(),
});

const checklistRoute = createRoute({
  ...route(
    'get',
    '/v1/me/business/{businessId}/documents',
    'The document checklist with each current upload (B03)',
  ),
  request: { params: business },
  responses: {
    200: {
      description: 'Required items first',
      content: {
        'application/json': {
          schema: z.object({
            data: z.array(
              z
                .object({
                  docType: z.string(),
                  folder: z.string(),
                  required: z.boolean(),
                  maxAgeMonths: z.number().int().nullable(),
                  hasExpiry: z.boolean(),
                  maxSizeBytes: z.number().int(),
                  allowedMime: z.array(z.string()),
                  document: z
                    .object({
                      id: z.uuid(),
                      fileName: z.string(),
                      version: z.number().int(),
                      uploadedAt: z.string(),
                      customerStatus: docStatus,
                    })
                    .nullable(),
                })
                .openapi('BusinessChecklistItem'),
            ),
          }),
        },
      },
    },
    ...problems(common),
  },
});

const uploadRoute = createRoute({
  ...route(
    'post',
    '/v1/me/business/{businessId}/documents',
    'Check a file and get a signed upload URL (B03, BR-KYB-10)',
  ),
  request: {
    params: business,
    body: {
      content: {
        'application/json': {
          schema: z.object({
            docType: z.string().regex(/^[A-Z][A-Z0-9_]{1,59}$/),
            documentId: z
              .uuid()
              .nullable()
              .openapi({ description: 'For a new version of this document' }),
            fileName: z.string().trim().min(1).max(200),
            mime: z.string().max(100),
            sizeBytes: z
              .number()
              .int()
              .min(0)
              .max(100 * 1024 * 1024),
            issuedOn: isoDate.nullable(),
            expiresOn: isoDate.nullable(),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: 'PUT the file to `upload.url` with `upload.headers`, then call complete',
      content: {
        'application/json': {
          schema: z.object({
            documentId: z.uuid(),
            version: z.number().int(),
            upload: z.object({
              url: z.string(),
              method: z.literal('PUT'),
              headers: z.record(z.string(), z.string()),
              expiresAt: z.string(),
            }),
          }),
        },
      },
    },
    ...problems({
      ...common,
      400: 'Invalid request',
      409: 'The application can no longer be changed, or the last version is still being checked',
      422: 'DOCUMENT_REJECTED (fields: FILE_TYPE_NOT_ALLOWED, FILE_TOO_LARGE, FILE_EMPTY, DATE_REQUIRED, TOO_OLD, DATED_IN_FUTURE, EXPIRY_REQUIRED, EXPIRED)',
      503: 'PROVIDER_UNAVAILABLE',
    }),
  },
});

const completeRoute = createRoute({
  ...route(
    'post',
    '/v1/me/business/{businessId}/documents/{documentId}/complete',
    'The file is uploaded: check and scan it (B03)',
  ),
  request: { params: document },
  responses: {
    200: {
      description: 'How the document reads now (received, or needs a new file)',
      content: { 'application/json': { schema: z.object({ customerStatus: docStatus }) } },
    },
    ...problems({
      ...common,
      400: 'Nothing uploaded yet (file: NOT_UPLOADED)',
      422: 'DOCUMENT_REJECTED (file: SIZE_MISMATCH)',
      503: 'PROVIDER_UNAVAILABLE (the scan is retried by calling complete again)',
    }),
  },
});

const submitRoute = createRoute({
  ...route('post', '/v1/me/business/{businessId}/submit', 'Submit the application (C4-05)'),
  request: { params: business },
  responses: {
    200: {
      description: 'Submitted; customerStatus says what happens next',
      content: {
        'application/json': {
          schema: z.object({
            customerStatus: z.object({
              label: z.string(),
              tone: z.string(),
              editable: z.boolean(),
            }),
          }),
        },
      },
    },
    ...problems({
      ...common,
      409: 'Already submitted or decided',
      422: 'APPLICATION_INCOMPLETE (fields list each missing answer, document or email)',
    }),
  },
});

const todosRoute = createRoute({
  ...route('get', '/v1/me/business/{businessId}/todos', 'What the reviewer asked for (B04, C4-13)'),
  request: { params: business },
  responses: {
    200: {
      description: 'Open first',
      content: {
        'application/json': {
          schema: z.object({
            data: z.array(
              z.object({
                id: z.uuid(),
                kind: z.enum(['DOCUMENT', 'PERSON', 'ANSWER', 'OTHER']),
                docType: z.string().nullable(),
                message: z.string(),
                done: z.boolean(),
                createdAt: z.string(),
              }),
            ),
          }),
        },
      },
    },
    ...problems(common),
  },
});

export function registerCustomerBusinessStepRoutes(
  app: OpenAPIHono<AppEnv>,
  deps?: CustomerRouteDeps,
) {
  // The guard for /v1/me/business/* is registered by registerCustomerBusinessRoutes.
  const begin = async (
    c: { var: AppEnv['Variables'] },
    businessId: string,
    roles: readonly BizRole[],
  ) => {
    const actor = c.var.actor;
    if (!deps || !actor || actor.actorType !== 'CUSTOMER') {
      throw new AppError(actor ? 'FORBIDDEN' : 'UNAUTHENTICATED');
    }
    const ctx = await actingFor(deps.db, tenantContextOf(actor), businessId, roles);
    const { requestId, ip, userAgent } = c.var.ctx;
    return { deps, ctx, meta: { requestId, ip, userAgent } };
  };
  const need = <T>(value: T | undefined): T => {
    if (!value) throw new AppError('PROVIDER_UNAVAILABLE');
    return value;
  };

  app.openapi(addPersonRoute, async (c) => {
    const { businessId } = c.req.valid('param');
    const { deps, ctx, meta } = await begin(c, businessId, EDIT);
    const added = await withTenant(deps.db, ctx, async (trx) =>
      addPerson(
        trx,
        ctx,
        await deps.keyring.forTenant(trx, ctx.tenantId),
        meta,
        businessId,
        c.req.valid('json'),
      ),
    );
    return c.json(added, 201);
  });

  app.openapi(updatePersonRoute, async (c) => {
    const { businessId, personId } = c.req.valid('param');
    const { deps, ctx, meta } = await begin(c, businessId, EDIT);
    const body = c.req.valid('json');
    await withTenant(deps.db, ctx, async (trx) =>
      updatePerson(
        trx,
        ctx,
        await deps.keyring.forTenant(trx, ctx.tenantId),
        meta,
        businessId,
        personId,
        {
          ...(body.email === undefined ? {} : { email: body.email }),
          ...(body.ownershipPct === undefined ? {} : { ownershipPct: body.ownershipPct }),
        },
      ),
    );
    return c.body(null, 204);
  });

  app.openapi(removePersonRoute, async (c) => {
    const { businessId, personId } = c.req.valid('param');
    const { deps, ctx, meta } = await begin(c, businessId, EDIT);
    await withTenant(deps.db, ctx, (trx) => removePerson(trx, ctx, meta, businessId, personId));
    return c.body(null, 204);
  });

  app.openapi(inviteRoute, async (c) => {
    const { businessId, personId } = c.req.valid('param');
    const { deps, ctx, meta } = await begin(c, businessId, EDIT);
    await invitePerson(need(deps.invites), ctx, meta, businessId, personId, (fn) =>
      withTenant(deps.db, ctx, async (trx) =>
        fn(trx, await deps.keyring.forTenant(trx, ctx.tenantId)),
      ),
    );
    return c.body(null, 202);
  });

  app.openapi(checklistRoute, async (c) => {
    const { businessId } = c.req.valid('param');
    const { deps, ctx } = await begin(c, businessId, READ);
    const data = await withTenant(deps.db, ctx, (trx) => businessChecklist(trx, businessId));
    return c.json({ data }, 200);
  });

  app.openapi(uploadRoute, async (c) => {
    const { businessId } = c.req.valid('param');
    const { deps, ctx, meta } = await begin(c, businessId, EDIT);
    const body = c.req.valid('json');
    const ticket = await requestUpload(
      need(deps.documents).storage,
      ctx,
      meta,
      { ...body, ownerType: 'BUSINESS', ownerId: businessId },
      londonDate(c.get('ctx').receivedAt),
      async (fn) =>
        withTenant(deps.db, ctx, async (trx) => {
          // Only while the business may still change its application (customerKybView.editable).
          await assertEditable(trx, businessId);
          return fn(trx);
        }),
    );
    return c.json(
      { ...ticket, upload: { ...ticket.upload, expiresAt: ticket.upload.expiresAt.toISOString() } },
      201,
    );
  });

  app.openapi(completeRoute, async (c) => {
    const { businessId, documentId } = c.req.valid('param');
    const { deps, ctx, meta } = await begin(c, businessId, EDIT);
    const ports = need(deps.documents);
    let status;
    try {
      status = await completeUpload(
        ports.storage,
        ports.scan,
        ctx,
        meta,
        { ownerType: 'BUSINESS', ownerId: businessId },
        documentId,
        (fn) => withTenant(deps.db, ctx, fn),
      );
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('PROVIDER_UNAVAILABLE');
    }
    return c.json({ customerStatus: customerDocumentView(status) }, 200);
  });

  app.openapi(submitRoute, async (c) => {
    const { businessId } = c.req.valid('param');
    const { deps, ctx, meta } = await begin(c, businessId, EDIT);
    const decisionDays = deps.settings ? await deps.settings.get('kyc.kyb_decision_days') : 2;
    const status = await submitApplication(
      { registry: need(deps.registry), decisionDays },
      ctx,
      meta,
      businessId,
      (fn) => withTenant(deps.db, ctx, fn),
      c.get('ctx').receivedAt,
    );
    return c.json({ customerStatus: customerKybView(status) }, 200);
  });

  app.openapi(todosRoute, async (c) => {
    const { businessId } = c.req.valid('param');
    const { deps, ctx } = await begin(c, businessId, READ);
    const data = await withTenant(deps.db, ctx, (trx) => businessTodos(trx, businessId));
    return c.json({ data }, 200);
  });
}
