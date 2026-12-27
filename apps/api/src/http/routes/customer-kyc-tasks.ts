// story: C3-04, C3-02 · 04a C3-02, C3-04 · 11 §3.2 (/customer/kyc) · BR-KYC-03 · rules 4, 11, 12
// The customer's KYC tasks and raising a limit:
//   GET  /v1/customer/kyc/tasks                                       open tasks (C3-04)
//   POST /v1/customer/kyc/tasks/{id}/documents                        sign an upload for a task
//   POST /v1/customer/kyc/tasks/{id}/documents/{documentId}/complete  scan it; clean = task done
//   POST /v1/customer/kyc/upgrade-requests                            ask for the next tier (C3-02)
// A task names the document asked for, never the template or the reviewer's reason (rule 12).
// Registered by registerCustomerKycRoutes, behind its sign-in.
import { AppError, londonDate } from '@nexus/core';
import { withTenant } from '@nexus/db';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  completeTaskUpload,
  openTasks,
  requestTaskUpload,
  requestUpgrade,
} from '../../modules/kyc';
import { requireCustomer, tenantContextOf } from '../auth';
import type { AppEnv } from '../context';
import { problemSchema } from '../problem';
import type { CustomerRouteDeps } from './customer-recipients';

export const kycTaskSchema = z
  .object({
    id: z.uuid(),
    kind: z.enum(['UPLOAD', 'ID_CHECK']).openapi({
      description: 'UPLOAD: send the document; ID_CHECK: do the ID check again, then submit',
    }),
    docType: z.enum(['PROOF_OF_ADDRESS', 'PROOF_OF_INCOME']).nullable(),
    status: z.enum(['OPEN', 'DONE', 'CANCELLED']),
    createdAt: z.iso.datetime(),
  })
  .openapi('KycTask');

const errors = (codes: Record<number, string>) =>
  Object.fromEntries(
    Object.entries({ 401: 'Not signed in', 403: 'Not a personal customer', ...codes }).map(
      ([status, description]) => [
        status,
        { description, content: { 'application/problem+json': { schema: problemSchema } } },
      ],
    ),
  );

const base = { tags: ['customer'], security: [{ bearer: [] }] };
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const taskParam = z.object({ id: z.uuid() });

const listRoute = createRoute({
  ...base,
  method: 'get',
  path: '/v1/customer/kyc/tasks',
  summary: 'What the customer is asked to send or do (C3-04)',
  middleware: [requireCustomer()] as const,
  responses: {
    200: {
      description: 'Open tasks, oldest first',
      content: { 'application/json': { schema: z.object({ data: z.array(kycTaskSchema) }) } },
    },
    ...errors({}),
  },
});

const uploadRoute = createRoute({
  ...base,
  method: 'post',
  path: '/v1/customer/kyc/tasks/{id}/documents',
  summary: 'Check a file for a task and get a signed upload URL (C3-04)',
  middleware: [requireCustomer()] as const,
  request: {
    params: taskParam,
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            fileName: z.string().trim().min(1).max(200),
            mime: z.string().max(100),
            sizeBytes: z
              .number()
              .int()
              .min(0)
              .max(100 * 1024 * 1024),
            issuedOn: isoDate.nullable(),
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
    ...errors({
      400: 'VALIDATION_FAILED (task: NOT_AN_UPLOAD)',
      404: 'No such task',
      409: 'INVALID_STATE_TRANSITION (the task is no longer open)',
      422: 'DOCUMENT_REJECTED (FILE_TYPE_NOT_ALLOWED, FILE_TOO_LARGE, DATE_REQUIRED, TOO_OLD, …)',
      503: 'PROVIDER_UNAVAILABLE',
    }),
  },
});

const completeRoute = createRoute({
  ...base,
  method: 'post',
  path: '/v1/customer/kyc/tasks/{id}/documents/{documentId}/complete',
  summary: 'The file is uploaded: scan it; a clean file completes the task (C3-04)',
  middleware: [requireCustomer()] as const,
  request: { params: z.object({ id: z.uuid(), documentId: z.uuid() }) },
  responses: {
    200: {
      description: 'The task and how the document reads now (received, or needs a new file)',
      content: {
        'application/json': {
          schema: z.object({
            task: z.object({ status: z.enum(['OPEN', 'DONE', 'CANCELLED']) }),
            document: z.object({ label: z.string(), tone: z.string(), provided: z.boolean() }),
          }),
        },
      },
    },
    ...errors({
      400: 'Nothing uploaded yet (file: NOT_UPLOADED)',
      404: 'No such task',
      409: 'INVALID_STATE_TRANSITION (the task is no longer open)',
      422: 'DOCUMENT_REJECTED (file: SIZE_MISMATCH)',
      503: 'PROVIDER_UNAVAILABLE (the scan is retried by calling complete again)',
    }),
  },
});

const upgradeRoute = createRoute({
  ...base,
  method: 'post',
  path: '/v1/customer/kyc/upgrade-requests',
  summary: 'Ask to raise the sending limit to the next tier (C3-02)',
  middleware: [requireCustomer()] as const,
  request: {
    body: {
      required: true,
      content: {
        'application/json': { schema: z.object({ targetTier: z.enum(['T2', 'T3']) }) },
      },
    },
  },
  responses: {
    201: {
      description: 'Asked: send the documents listed in tasks (none: under review at once)',
      content: {
        'application/json': {
          schema: z
            .object({
              id: z.uuid(),
              status: z.enum(['DOCUMENTS_NEEDED', 'UNDER_REVIEW']),
              tasks: z.array(kycTaskSchema),
            })
            .openapi('KycUpgradeRequest'),
        },
      },
    },
    ...errors({
      400: 'VALIDATION_FAILED (targetTier: NOT_THE_NEXT_TIER)',
      409: 'INVALID_STATE_TRANSITION (not verified, at the top tier, or a request is open)',
    }),
  },
});

const taskView = (t: Awaited<ReturnType<typeof openTasks>>[number]) => ({
  id: t.id,
  kind: t.kind,
  docType: t.docType,
  status: t.status,
  createdAt: t.createdAt,
});

export function registerCustomerKycTaskRoutes(
  app: OpenAPIHono<AppEnv>,
  deps: CustomerRouteDeps | undefined,
) {
  const begin = (c: { var: AppEnv['Variables'] }) => {
    const actor = c.var.actor;
    if (!deps || !actor) throw new AppError('UNAUTHENTICATED');
    const ctx = tenantContextOf(actor);
    if (!ctx.customerId) throw new AppError('FORBIDDEN');
    const { requestId, ip, userAgent } = c.var.ctx;
    return { deps, ctx, customerId: ctx.customerId, meta: { requestId, ip, userAgent } };
  };
  const ports = (d: CustomerRouteDeps) => {
    if (!d.documents) throw new AppError('PROVIDER_UNAVAILABLE');
    return d.documents;
  };

  app.openapi(listRoute, async (c) => {
    const { deps: d, ctx, customerId } = begin(c);
    const tasks = await withTenant(d.db, ctx, (trx) => openTasks(trx, customerId));
    return c.json({ data: tasks.map(taskView) }, 200);
  });

  app.openapi(uploadRoute, async (c) => {
    const { deps: d, ctx, customerId, meta } = begin(c);
    const { id } = c.req.valid('param');
    const ticket = await requestTaskUpload(
      ports(d).storage,
      ctx,
      meta,
      customerId,
      id,
      c.req.valid('json'),
      londonDate(c.var.ctx.receivedAt),
      (fn) => withTenant(d.db, ctx, fn),
    );
    return c.json(
      { ...ticket, upload: { ...ticket.upload, expiresAt: ticket.upload.expiresAt.toISOString() } },
      201,
    );
  });

  app.openapi(completeRoute, async (c) => {
    const { deps: d, ctx, customerId, meta } = begin(c);
    const { id, documentId } = c.req.valid('param');
    try {
      const out = await completeTaskUpload(ports(d), ctx, meta, customerId, id, documentId, (fn) =>
        withTenant(d.db, ctx, fn),
      );
      return c.json(out, 200);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('PROVIDER_UNAVAILABLE');
    }
  });

  app.openapi(upgradeRoute, async (c) => {
    const { deps: d, ctx, customerId, meta } = begin(c);
    const { targetTier } = c.req.valid('json');
    const poa = d.settings ? await d.settings.get('kyc.poa') : true;
    const out = await withTenant(d.db, ctx, (trx) =>
      requestUpgrade(trx, ctx, meta, customerId, targetTier, { poa }),
    );
    return c.json({ ...out, tasks: out.tasks.map(taskView) }, 201);
  });
}
