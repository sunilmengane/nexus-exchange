// story: C8-02 · A GBP minor-units amount from a URL: digits only, positive, at most 12 digits.
export function isAmountMinorString(value: string): boolean {
  return /^[1-9]\d{0,11}$/.test(value);
}
