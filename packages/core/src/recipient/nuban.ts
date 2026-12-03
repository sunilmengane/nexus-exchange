// story: C6-02 · BR-RC-02 · CBN NUBAN standard (revised 2018): a Nigerian account number is 10
// digits, the last a check digit over the institution code and the 9-digit serial. Checked before
// any provider call, so a typo never reaches a name enquiry.

const WEIGHTS = [3, 7, 3, 3, 7, 3, 3, 7, 3, 3, 7, 3, 3, 7, 3] as const;

/**
 * True when `accountNumber` is a valid NUBAN for the bank: 3-digit (deposit money bank) or
 * 5-to-6-digit (other institutions) codes, padded to 6 digits as the revised standard does.
 */
export function isValidNuban(bankCode: string, accountNumber: string): boolean {
  if (!/^\d{3,6}$/.test(bankCode) || !/^\d{10}$/.test(accountNumber)) return false;
  const digits = `${bankCode.padStart(6, '0')}${accountNumber.slice(0, 9)}`;
  let sum = 0;
  for (let i = 0; i < WEIGHTS.length; i++) sum += Number(digits[i]) * (WEIGHTS[i] ?? 0);
  return (10 - (sum % 10)) % 10 === Number(accountNumber[9]);
}
