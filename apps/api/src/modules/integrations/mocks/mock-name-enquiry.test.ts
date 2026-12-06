// story: C6-02 · P11-02 · The mock name enquiry's scenarios.
import { describe, expect, it } from 'vitest';
import { mockNameEnquiry } from './mock-name-enquiry';

const ask = (accountNumber: string) =>
  mockNameEnquiry().nameEnquiry({
    country: 'NG',
    bankCode: '058',
    accountNumber,
    reference: `r-${accountNumber}`,
  });

describe('mock name enquiry (P11-02 scenarios)', () => {
  it('returns the fake holder of a listed account, the same for every call', async () => {
    expect(await ask('0123456785')).toMatchObject({ status: 'FOUND', accountName: 'MAMA ADEBAYO' });
    const a = await ask('0000014579');
    expect(a.status).toBe('FOUND');
    expect(await ask('0000014579')).toEqual(a);
  });

  it('…0000 is unavailable, …9999 does not exist', async () => {
    expect(await ask('1234560000')).toEqual({ status: 'UNAVAILABLE' });
    expect((await ask('1234569999')).status).toBe('NOT_FOUND');
  });

  it('refuses anything that is not a NUBAN', async () => {
    await expect(ask('12345')).rejects.toThrow();
  });
});
