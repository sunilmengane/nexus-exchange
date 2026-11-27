// story: P19-05 · Serialises parsed values back to the 11 §1 wire format (amountMinor strings), for
// the app's own route handlers. The inverse of the zod transforms in schemas.ts.
import type { Money } from '@nexus/core';
import type { Quote } from './schemas';

export interface WireMoney {
  amountMinor: string;
  currency: string;
}

export function moneyToWire(m: Money): WireMoney {
  return { amountMinor: m.minor.toString(), currency: m.currency };
}

export function quoteToWire(q: Quote) {
  return {
    ...q,
    send: moneyToWire(q.send),
    receive: moneyToWire(q.receive),
    fee: moneyToWire(q.fee),
    total: moneyToWire(q.total),
  };
}

/** RFC 7807 problem (11 §4). */
export function problem(status: number, code: string, title: string) {
  return Response.json(
    { type: `https://errors.nexus.exchange/${code}`, title, status, code },
    { status, headers: { 'content-type': 'application/problem+json' } },
  );
}
