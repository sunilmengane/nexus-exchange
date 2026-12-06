// story: C6-02 · P11-02 (mock scenarios) · rule 9 · 19 · Offline name enquiry: nothing leaves the
// machine. FAKE account names only. Scenarios, chosen by the account number so tests and local
// demos can reach every path:
//   ends in 0000 -> UNAVAILABLE (provider down: the recipient can be saved UNVERIFIED)
//   ends in 9999 -> NOT_FOUND
//   listed below -> that fake holder (valid NUBANs of the local sample recipients)
//   anything else -> a fake holder picked from the number, so the same number always gives the
//                    same name (type that name to see a verified match, another to see a mismatch)
import { createHash } from 'node:crypto';
import type { NameEnquiryPort, NameEnquiryRequest } from '../ports/name-enquiry';

const KNOWN: Readonly<Record<string, string>> = {
  '0123456785': 'MAMA ADEBAYO',
  '0987654326': 'KUNLE ADEBAYO',
  '1122334457': 'NGOZI EZE',
};

const FAKE_HOLDERS = [
  'ADAEZE OKAFOR',
  'BABATUNDE OLATUNJI',
  'CHINEDU NWANKWO',
  'FUNMILAYO ADEYEMI',
  'IBRAHIM MUSA',
  'OLUWASEUN BELLO',
] as const;

const ref = (req: NameEnquiryRequest) =>
  `mock-ne-${createHash('sha256').update(req.reference).digest('hex').slice(0, 16)}`;

export function mockNameEnquiry(): NameEnquiryPort {
  return {
    async nameEnquiry(req) {
      if (!/^\d{10}$/.test(req.accountNumber)) throw new Error('mock name enquiry: NUBAN expected');
      if (req.accountNumber.endsWith('0000')) return { status: 'UNAVAILABLE' };
      if (req.accountNumber.endsWith('9999')) return { status: 'NOT_FOUND', providerRef: ref(req) };
      const known = KNOWN[req.accountNumber];
      const pick = Number(
        BigInt(`0x${createHash('sha256').update(req.accountNumber).digest('hex').slice(0, 8)}`) %
          BigInt(FAKE_HOLDERS.length),
      );
      return {
        status: 'FOUND',
        accountName: known ?? FAKE_HOLDERS[pick] ?? 'ADAEZE OKAFOR',
        providerRef: ref(req),
      };
    },
  };
}
