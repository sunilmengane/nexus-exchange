// story: C8-02 · The card page for a transfer. total and to are for display only: the API charges
// the transfer's own total.
export function cardPayHref(t: { id: string; totalMinor: bigint; recipientName: string }): string {
  const query = new URLSearchParams({
    transfer: t.id,
    total: t.totalMinor.toString(),
    to: t.recipientName,
  });
  return `/send/pay/card?${query.toString()}`;
}

// story: C8-02 · The mock 3-D Secure page's ?return=: only a path on this site (no open redirect;
// a path starting // would be read as another host).
export function safeReturnPath(back: string | undefined): string {
  try {
    const url = new URL(back ?? '', 'http://local.invalid');
    const path = url.pathname + url.search;
    if (back && path.startsWith('/') && !path.startsWith('//')) return path;
  } catch {
    // Not an address: fall through to the default.
  }
  return '/transfers';
}

// story: C8-02 · A GBP minor-units amount from a URL: digits only, positive, at most 12 digits.
export function isAmountMinorString(value: string): boolean {
  return /^[1-9]\d{0,11}$/.test(value);
}
