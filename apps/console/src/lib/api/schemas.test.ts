// story: C2-01 · Customer references from sign-up (customer.next_customer_ref) start at CUS-100001.
import { describe, expect, it } from 'vitest';
import { tenantCustomerSchema } from './schemas';

const ref = (value: string) => tenantCustomerSchema.shape.ref.safeParse(value).success;

describe('tenantCustomerSchema.ref', () => {
  it('accepts sample references and the six-digit ones sign-up creates', () => {
    expect(ref('CUS-20418')).toBe(true);
    expect(ref('CUS-100001')).toBe(true);
    expect(ref('BUS-00012')).toBe(true);
  });
  it('refuses anything that is not CUS- or BUS- and at least five digits', () => {
    expect(ref('CUS-1234')).toBe(false);
    expect(ref('NX-12345')).toBe(false);
    expect(ref('CUS-12a45')).toBe(false);
  });
});
