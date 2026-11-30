// story: P21-01 · BR-ST-03 (caches refresh within 30 s) · BR-ST-04 · The settings cache.
import { describe, expect, it, vi } from 'vitest';
import {
  SETTINGS_CACHE_TTL_MS,
  createSettingsService,
  type SettingIssue,
  type StoredSetting,
} from './index';

function harness(initial: StoredSetting[] = []) {
  let rows = initial;
  let clock = 1_000;
  const issues: SettingIssue[] = [];
  const load = vi.fn(async () => rows);
  const service = createSettingsService({
    load,
    now: () => clock,
    onIssue: (issue) => issues.push(issue),
  });
  return {
    service,
    load,
    issues,
    setRows: (next: StoredSetting[]) => (rows = next),
    advance: (ms: number) => (clock += ms),
  };
}

describe('SettingsService', () => {
  it('returns typed stored values (money as bigint)', async () => {
    const { service } = harness([
      { key: 'limits.lock', value: 30 },
      { key: 'kyc.tier1', value: { amount: '250000', currency: 'GBP' } },
    ]);
    expect(await service.get('limits.lock')).toBe(30);
    expect(await service.get('kyc.tier1')).toEqual({ minor: 250_000n, currency: 'GBP' });
  });

  it('reads all settings in one query and serves repeat reads from the cache', async () => {
    const { service, load } = harness([{ key: 'modules.send', value: false }]);
    await service.get('modules.send');
    await service.get('limits.lock');
    expect(await service.getMany(['modules.send', 'security.pwd'])).toEqual({
      'modules.send': false,
      'security.pwd': 12,
    });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('shares one load between concurrent first reads', async () => {
    const { service, load } = harness();
    await Promise.all([service.get('modules.send'), service.get('limits.lock')]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('BR-ST-03: a changed value is seen once the 30 s cache expires', async () => {
    const { service, load, setRows, advance } = harness([{ key: 'modules.send', value: true }]);
    expect(await service.get('modules.send')).toBe(true);
    setRows([{ key: 'modules.send', value: false }]);
    advance(SETTINGS_CACHE_TTL_MS - 1);
    expect(await service.get('modules.send')).toBe(true);
    advance(1);
    expect(await service.get('modules.send')).toBe(false);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('bust() makes the next read go to the database at once', async () => {
    const { service, setRows } = harness([{ key: 'limits.cap', value: 100 }]);
    expect(await service.get('limits.cap')).toBe(100);
    setRows([{ key: 'limits.cap', value: 150 }]);
    service.bust();
    expect(await service.get('limits.cap')).toBe(150);
  });

  it('a load that started before bust() does not refill the cache with old values', async () => {
    let release: (rows: StoredSetting[]) => void = () => {};
    const loads: StoredSetting[][] = [];
    const load = vi.fn(
      () =>
        new Promise<StoredSetting[]>((resolve) => {
          release = (rows) => {
            loads.push(rows);
            resolve(rows);
          };
        }),
    );
    const service = createSettingsService({ load, onIssue: () => {} });
    const stale = service.get('limits.cap');
    service.bust();
    release([{ key: 'limits.cap', value: 100 }]);
    expect(await stale).toBe(100);
    const fresh = service.get('limits.cap');
    release([{ key: 'limits.cap', value: 150 }]);
    expect(await fresh).toBe(150);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('falls back to the default for a missing or invalid row and reports it without the value', async () => {
    const { service, issues } = harness([{ key: 'limits.cap', value: 999 }]);
    expect(await service.get('limits.cap')).toBe(100);
    expect(await service.get('security.pwd')).toBe(12);
    expect(issues).toContainEqual({ key: 'limits.cap', issue: 'invalid' });
    expect(issues).toContainEqual({ key: 'security.pwd', issue: 'missing' });
    expect(JSON.stringify(issues)).not.toContain('999');
  });

  it('fails (no silent defaults) when the database cannot be read, and retries next time', async () => {
    const { service, load } = harness([{ key: 'modules.send', value: false }]);
    load.mockRejectedValueOnce(new Error('connection refused'));
    await expect(service.get('modules.send')).rejects.toThrow('connection refused');
    expect(await service.get('modules.send')).toBe(false);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
