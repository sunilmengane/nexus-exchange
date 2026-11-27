// story: P22-02 · 09 §0.2 · rule 4 · Context validation (no database needed)
import { describe, expect, it } from 'vitest';
import { InvalidDbContextError, platformSettings, tenantSettings } from './context';
import { withTenant } from './with-tenant';

const T = 'A0000000-0000-4000-8000-00000000000A';
const U = 'c0000000-0000-4000-8000-00000000000c';

describe('tenantSettings', () => {
  it('normalises ids and leaves customer empty for staff', () => {
    expect(tenantSettings({ tenantId: T, actorType: 'TENANT_STAFF', actorId: U })).toEqual({
      tenantId: T.toLowerCase(),
      actorId: U,
      actorType: 'TENANT_STAFF',
      customerId: '',
    });
  });

  it('requires a customer id for customers, and only for customers', () => {
    expect(() => tenantSettings({ tenantId: T, actorType: 'CUSTOMER', actorId: U })).toThrow(
      InvalidDbContextError,
    );
    expect(
      tenantSettings({ tenantId: T, actorType: 'CUSTOMER', actorId: U, customerId: U }).customerId,
    ).toBe(U);
    expect(() =>
      tenantSettings({ tenantId: T, actorType: 'TENANT_STAFF', actorId: U, customerId: U }),
    ).toThrow('customerId is only for CUSTOMER actors');
  });

  it('allows a missing actor id only for SYSTEM', () => {
    expect(tenantSettings({ tenantId: T, actorType: 'SYSTEM', actorId: null }).actorId).toBe('');
    expect(() => tenantSettings({ tenantId: T, actorType: 'TENANT_STAFF', actorId: null })).toThrow(
      'actorId must be a UUID',
    );
  });

  it('rejects anything that is not a UUID, so nothing odd reaches set_config', () => {
    for (const bad of [
      '',
      'not-a-uuid',
      `${T}'; drop table x; --`,
      '00000000-0000-0000-0000-000000000000',
    ]) {
      expect(() => tenantSettings({ tenantId: bad, actorType: 'SYSTEM', actorId: null })).toThrow(
        'tenantId must be a UUID',
      );
    }
    expect(() => tenantSettings({ tenantId: T, actorType: 'ROOT' as never, actorId: U })).toThrow(
      'unknown actorType',
    );
  });
});

describe('platformSettings', () => {
  it('never sets a tenant and accepts only platform staff or system', () => {
    expect(platformSettings({ actorType: 'PLATFORM_STAFF', actorId: U })).toEqual({
      tenantId: '',
      actorId: U,
      actorType: 'PLATFORM_STAFF',
      customerId: '',
    });
    expect(() => platformSettings({ actorType: 'CUSTOMER' as never, actorId: U })).toThrow(
      InvalidDbContextError,
    );
  });
});

describe('withTenant', () => {
  it('rejects (never throws synchronously) on a malformed context, before using the database', async () => {
    const db = new Proxy(
      {},
      {
        get: () => {
          throw new Error('database touched');
        },
      },
    ) as never;
    let result: Promise<number> | undefined;
    expect(() => {
      result = withTenant(
        db,
        { tenantId: 'nope', actorType: 'SYSTEM', actorId: null },
        async () => 1,
      );
    }).not.toThrow();
    await expect(result).rejects.toBeInstanceOf(InvalidDbContextError);
  });
});
