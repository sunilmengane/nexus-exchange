// story: P19-05 · Serialises parsed values back to the 11 §1 wire format (amountMinor strings), for
// the app's own route handlers. The inverse of the zod transforms in schemas.ts.
import type { Money } from '@nexus/core';
import type { CreatedTransfer, CustomerTransfer, Quote } from './schemas';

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

export function customerTransferToWire(t: CustomerTransfer) {
  return { ...t, send: moneyToWire(t.send), receive: moneyToWire(t.receive) };
}

export function createdTransferToWire(t: CreatedTransfer) {
  return {
    ...customerTransferToWire(t),
    quote: quoteToWire(t.quote),
    lockExpiresAt: t.lockExpiresAt,
  };
}

/** RFC 7807 problem (11 §4). */
export function problem(status: number, code: string, title: string) {
  return Response.json(
    { type: `https://errors.nexus.exchange/${code}`, title, status, code },
    { status, headers: { 'content-type': 'application/problem+json' } },
  );
}
