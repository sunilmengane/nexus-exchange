// story: P10-01, C4-12 · 19 · rule 9 · The upload and download target of the offline object storage:
// a browser PUTs a file to the signed URL the mock issued, exactly as it would to Supabase Storage.
// Registered only when the mock storage is in use (CONNECTOR_MODE=mock, never production); the HMAC
// signature and expiry are checked on every call. Plain routes: not part of the public contract.
// C3-04: the website (another origin) PUTs from the browser, so the routes answer CORS as Supabase
// Storage does; any origin, since only the signed URL grants anything and this is local mock only.
import type { OpenAPIHono } from '@hono/zod-openapi';
import { cors } from 'hono/cors';
import {
  MOCK_STORAGE_ROUTE,
  isMockBucket,
  type MockObjectStorage,
} from '../../modules/integrations';
import type { AppEnv } from '../context';

const MAX_BYTES = 50 * 1024 * 1024;

export function registerMockStorageRoutes(app: OpenAPIHono<AppEnv>, storage: MockObjectStorage) {
  const target = (c: {
    req: {
      param: (k: string) => string | undefined;
      path: string;
      query: (k: string) => string | undefined;
    };
  }) => {
    const bucket = c.req.param('bucket') ?? '';
    const path = c.req.path.slice(`${MOCK_STORAGE_ROUTE}/${bucket}/`.length);
    return {
      bucket,
      path,
      expires: Number(c.req.query('expires')),
      sig: c.req.query('sig') ?? '',
    };
  };

  app.use(
    `${MOCK_STORAGE_ROUTE}/*`,
    cors({
      origin: (origin) => origin,
      allowMethods: ['PUT', 'GET'],
      allowHeaders: ['content-type'],
      maxAge: 600,
    }),
  );

  app.put(`${MOCK_STORAGE_ROUTE}/:bucket/*`, async (c) => {
    const t = target(c);
    if (!isMockBucket(t.bucket) || !storage.verify('PUT', t.bucket, t.path, t.expires, t.sig)) {
      return c.body(null, 403);
    }
    const body = new Uint8Array(await c.req.arrayBuffer());
    if (body.byteLength > MAX_BYTES) return c.body(null, 413);
    await storage.write(t.bucket, t.path, body);
    return c.body(null, 200);
  });

  app.get(`${MOCK_STORAGE_ROUTE}/:bucket/*`, async (c) => {
    const t = target(c);
    if (!isMockBucket(t.bucket) || !storage.verify('GET', t.bucket, t.path, t.expires, t.sig)) {
      return c.body(null, 403);
    }
    const body = await storage.read(t.bucket, t.path);
    if (!body) return c.body(null, 404);
    return c.body(body as Uint8Array<ArrayBuffer>, 200, {
      'content-type': 'application/octet-stream',
    });
  });
}
