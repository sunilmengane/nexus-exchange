// story: C2-01 · 04a C2-01 AC1 (mobile in E.164, country picker, default GB) · 14 §5 · A phone number
// as typed (with spaces, a leading 0 or +country) becomes E.164, or null when it cannot be a number
// of that country. The check is on the country's possible lengths, not its allocated ranges: the
// SMS code proves the number anyway, and the Ofcom drama range (07700 900xxx) that fake data uses is
// not "allocated" (OQ-113).
import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';

/** E.164 ("+447700900123") for a possible number, read in `defaultCountry` without a +country. */
export function normalisePhone(input: string, defaultCountry = 'GB'): string | null {
  // Nobody types a phone number longer than this; longer input is never parsed.
  if (input.length === 0 || input.length > 40) return null;
  const parsed = parsePhoneNumberFromString(input, defaultCountry as CountryCode);
  return parsed?.isPossible() ? parsed.number : null;
}
