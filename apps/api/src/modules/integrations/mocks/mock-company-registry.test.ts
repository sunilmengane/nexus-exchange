// story: C4-01 · P11-02 · rule 9: the offline registry reaches every B01 path.
import { describe, expect, it } from 'vitest';
import { companyRegistryPort } from '../company-registry';
import { MockInProductionError } from '../messaging';
import { mockCompanyRegistry } from './mock-company-registry';

describe('mock company registry', () => {
  const registry = mockCompanyRegistry();

  it('finds a company by name or number', async () => {
    expect((await registry.search('GB', 'adeb')).map((h) => h.registrationNumber)).toEqual([
      '12873456',
    ]);
    expect((await registry.search('GB', '12873456'))[0]?.legalName).toBe('ADEBAYO FOODS LTD');
    expect(await registry.search('GB', 'a')).toEqual([]);
    expect(await registry.search('NG', 'adeb')).toEqual([]);
  });

  it('returns officers and owners, and null for an unknown number', async () => {
    const company = await registry.company('GB', '12873456');
    expect(company?.officers).toHaveLength(1);
    expect(company?.owners.map((o) => o.ownershipPct)).toEqual(['50', '25']);
    expect(await registry.company('GB', '00000001')).toBeNull();
  });

  it('is refused in production (EC-ST-14)', () => {
    expect(() => companyRegistryPort('mock', 'production')).toThrow(MockInProductionError);
    expect(companyRegistryPort('mock', 'preview').source).toBe('MOCK');
  });
});
