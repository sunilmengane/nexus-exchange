'use client';
// story: C7-01 via P19-05 · Fetches an indicative quote for the typed amount: debounced so typing
// "300" asks once, cached per amount, parsed through the 11 §5 schema like every API response.
import type { Money } from '@nexus/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { quoteSchema, type Quote } from './api/schemas';
import { moneyToWire } from './api/wire';

export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}

export async function fetchIndicativeQuote(
  send: Money,
  signal?: AbortSignal,
  live = false,
): Promise<Quote> {
  const response = await fetch('/api/quotes/indicative', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ send: moneyToWire(send), to: 'NGN', ...(live ? { live } : {}) }),
    signal: signal ?? null,
  });
  if (!response.ok) throw new Error(`quote failed: ${response.status}`);
  return quoteSchema.parse(await response.json());
}

/** `sendMinor` null or not positive: no request (the field is empty or invalid). */
export function useIndicativeQuote(
  sendMinor: bigint | null,
  {
    debounceMs = 300,
    refreshMs,
    live = false,
  }: { debounceMs?: number; refreshMs?: number; live?: boolean } = {},
) {
  const settled = useDebouncedValue(sendMinor, debounceMs);
  const enabled = settled !== null && settled > 0n;
  return useQuery({
    queryKey: ['indicative-quote', 'GBP', 'NGN', settled?.toString() ?? '', live],
    queryFn: ({ signal }) =>
      fetchIndicativeQuote({ minor: settled ?? 0n, currency: 'GBP' }, signal, live),
    enabled,
    staleTime: 30_000,
    // BR-QT-01: while the customer edits, the indicative quote refreshes (every 30 s on W02)
    refetchInterval: enabled && refreshMs ? refreshMs : false,
    placeholderData: (previous) => previous,
  });
}
