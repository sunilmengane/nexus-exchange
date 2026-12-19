// story: P10-01, P10-02 · rule 9: offline storage signs URLs, keeps files, moves them; the scan finds EICAR.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MockInProductionError } from '../messaging';
import { documentPorts } from '../documents';
import { mockMalwareScan } from './mock-malware-scan';
import { mockObjectStorage } from './mock-object-storage';

const path = 'a0000000-0000-4000-8000-00000000000a/d0000000-0000-4000-8000-00000000000a/1';

describe('mock object storage and scan', () => {
  it('signs upload URLs that only verify for the same operation, path and time', async () => {
    let t = 1_000_000_000_000;
    const storage = mockObjectStorage(
      'http://api.test',
      await mkdtemp(join(tmpdir(), 'st-')),
      undefined,
      () => t,
    );
    const up = await storage.signedUploadUrl({
      bucket: 'quarantine',
      path,
      mime: 'application/pdf',
      sizeBytes: 3,
      expiresInSeconds: 600,
    });
    const u = new URL(up.url);
    const expires = Number(u.searchParams.get('expires'));
    const sig = u.searchParams.get('sig') ?? '';
    expect(storage.verify('PUT', 'quarantine', path, expires, sig)).toBe(true);
    expect(storage.verify('GET', 'quarantine', path, expires, sig)).toBe(false);
    expect(storage.verify('PUT', 'documents', path, expires, sig)).toBe(false);
    t += 601_000;
    expect(storage.verify('PUT', 'quarantine', path, expires, sig)).toBe(false);
  });

  it('stores, scans and moves a file', async () => {
    const storage = mockObjectStorage('http://api.test', await mkdtemp(join(tmpdir(), 'st-')));
    const scan = mockMalwareScan(storage);
    expect(await storage.stat({ bucket: 'quarantine', path })).toBeNull();
    await storage.write('quarantine', path, Buffer.from('%PDF-1.7 fake'));
    expect((await storage.stat({ bucket: 'quarantine', path }))?.sizeBytes).toBe(13);
    expect(await scan.scan({ bucket: 'quarantine', path })).toBe('CLEAN');
    await storage.move({ from: 'quarantine', to: 'documents', path });
    await storage.move({ from: 'quarantine', to: 'documents', path });
    expect(await storage.stat({ bucket: 'quarantine', path })).toBeNull();
    expect(await storage.stat({ bucket: 'documents', path })).not.toBeNull();
    await storage.write(
      'quarantine',
      path,
      Buffer.from('X5O!P%@AP EICAR-STANDARD-ANTIVIRUS-TEST-FILE!'),
    );
    expect(await scan.scan({ bucket: 'quarantine', path })).toBe('INFECTED');
  });

  it('refuses odd paths and production (EC-ST-14)', async () => {
    const storage = mockObjectStorage('http://api.test');
    await expect(storage.stat({ bucket: 'quarantine', path: '../etc/passwd' })).rejects.toThrow();
    expect(() => documentPorts('mock', 'http://api.test', undefined, 'production')).toThrow(
      MockInProductionError,
    );
  });
});
