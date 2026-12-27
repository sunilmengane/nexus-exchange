// story: P10-01, C4-12 · P11-02 · rule 9 · 19 · Offline object storage: files are kept under a local
// folder (MOCK_STORAGE_DIR) and "signed" URLs point at the API's own mock storage route, which checks
// an HMAC of bucket, path and expiry. Local machines and CI only (fake documents only); production
// refuses it (../object-storage.ts).
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ObjectStoragePort, StorageBucket } from '../ports/object-storage';

export const DEFAULT_MOCK_STORAGE_DIR = join(tmpdir(), 'nexus-mock-storage');
export const MOCK_STORAGE_ROUTE = '/mock-storage';

const PATH = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9]+$/;
const BUCKETS: readonly StorageBucket[] = ['quarantine', 'documents'];

export interface MockObjectStorage extends ObjectStoragePort {
  /** Used by the mock storage route: a valid signature for this operation, not expired. */
  verify(op: 'PUT' | 'GET', bucket: string, path: string, expires: number, sig: string): boolean;
  write(bucket: StorageBucket, path: string, body: Uint8Array): Promise<void>;
  read(bucket: StorageBucket, path: string): Promise<Uint8Array | null>;
}

export function isMockBucket(value: string): value is StorageBucket {
  return (BUCKETS as readonly string[]).includes(value);
}

export function mockObjectStorage(
  apiBaseUrl: string,
  dir = DEFAULT_MOCK_STORAGE_DIR,
  secret: Buffer = randomBytes(32),
  now: () => number = Date.now,
): MockObjectStorage {
  const file = (bucket: StorageBucket, path: string) => {
    if (!PATH.test(path)) throw new Error('mock storage: unexpected path');
    return join(dir, bucket, path);
  };
  const sign = (op: string, bucket: string, path: string, expires: number) =>
    createHmac('sha256', secret)
      .update(`${op}\n${bucket}\n${path}\n${expires}`)
      .digest('base64url');
  const url = (op: 'PUT' | 'GET', bucket: string, path: string, seconds: number) => {
    const expires = Math.floor(now() / 1000) + seconds;
    return {
      url: `${apiBaseUrl}${MOCK_STORAGE_ROUTE}/${bucket}/${path}?expires=${expires}&sig=${sign(op, bucket, path, expires)}`,
      expires,
    };
  };

  return {
    async signedUploadUrl({ bucket, path, mime, expiresInSeconds }) {
      file(bucket, path);
      const { url: u, expires } = url('PUT', bucket, path, expiresInSeconds);
      return {
        url: u,
        method: 'PUT',
        headers: { 'content-type': mime },
        expiresAt: new Date(expires * 1000),
      };
    },
    async put({ bucket, path, body }) {
      const target = file(bucket, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, body);
    },
    async stat({ bucket, path }) {
      const body = await readFile(file(bucket, path)).catch(() => null);
      if (!body) return null;
      return {
        sizeBytes: body.byteLength,
        sha256: createHash('sha256').update(body).digest('hex'),
        head: new Uint8Array(body.subarray(0, 16)),
      };
    },
    async move({ from, to, path }) {
      const target = file(to, path);
      const already = await stat(target).catch(() => null);
      if (already) return;
      await mkdir(dirname(target), { recursive: true });
      await rename(file(from, path), target);
    },
    async signedDownloadUrl({ bucket, path, expiresInSeconds }) {
      file(bucket, path);
      return url('GET', bucket, path, expiresInSeconds).url;
    },
    verify(op, bucket, path, expires, sig) {
      if (!isMockBucket(bucket) || !PATH.test(path)) return false;
      if (!Number.isInteger(expires) || expires * 1000 < now()) return false;
      const want = Buffer.from(sign(op, bucket, path, expires));
      const got = Buffer.from(sig);
      return want.length === got.length && timingSafeEqual(want, got);
    },
    async write(bucket, path, body) {
      const target = file(bucket, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, body);
    },
    async read(bucket, path) {
      return readFile(file(bucket, path)).catch(() => null);
    },
  };
}
