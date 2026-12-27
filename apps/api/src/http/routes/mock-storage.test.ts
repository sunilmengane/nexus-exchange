// story: P10-01, C4-12, C3-04 · The mock storage takes a browser's PUT from the website (another
// origin), as Supabase Storage does: the CORS preflight is answered and the response may be read.
import { OpenAPIHono } from '@hono/zod-openapi';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mockObjectStorage } from '../../modules/integrations';
import type { AppEnv } from '../context';
import { registerMockStorageRoutes } from './mock-storage';

const API = 'http://localhost:3002';
const WEB = 'http://localhost:3000';

function app() {
  const storage = mockObjectStorage(API, mkdtempSync(join(tmpdir(), 'mock-storage-test-')));
  const hono = new OpenAPIHono<AppEnv>();
  registerMockStorageRoutes(hono, storage);
  return { hono, storage };
}

describe('mock storage CORS (C3-04)', () => {
  it('answers the preflight of a cross-origin PUT', async () => {
    const { hono } = app();
    const res = await hono.request('/mock-storage/quarantine/t/d/1', {
      method: 'OPTIONS',
      headers: {
        origin: WEB,
        'access-control-request-method': 'PUT',
        'access-control-request-headers': 'content-type',
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(WEB);
    expect(res.headers.get('access-control-allow-methods')).toContain('PUT');
    expect(res.headers.get('access-control-allow-headers')?.toLowerCase()).toContain(
      'content-type',
    );
  });

  it('lets the website read the result of a signed PUT', async () => {
    const { hono, storage } = app();
    const signed = await storage.signedUploadUrl({
      bucket: 'quarantine',
      path: '10000000-0000-4000-8000-000000000001/20000000-0000-4000-8000-000000000001/1',
      mime: 'application/pdf',
      sizeBytes: 9,
      expiresInSeconds: 60,
    });
    const res = await hono.request(signed.url.slice(API.length), {
      method: 'PUT',
      headers: { origin: WEB, 'content-type': 'application/pdf' },
      body: '%PDF-1.7\n',
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(WEB);
  });
});
