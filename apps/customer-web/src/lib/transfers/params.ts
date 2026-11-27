// story: C11-01 · W04 URL parameters, validated: anything unexpected falls back to a safe default
// rather than being passed on to the API.
import type { TransferFilter } from '../api/customer-api-contract';

export const TRANSFER_FILTERS: readonly TransferFilter[] = [
  'ALL',
  'NEEDS_YOU',
  'IN_PROGRESS',
  'DONE',
];
const MAX_QUERY = 60;

export interface ActivityParams {
  filter: TransferFilter;
  q: string;
  cursor: string | null;
}

export function parseActivityParams(
  raw: Record<string, string | string[] | undefined>,
): ActivityParams {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
  const filter = one(raw.filter);
  const cursor = one(raw.cursor);
  return {
    filter: (TRANSFER_FILTERS as readonly string[]).includes(filter)
      ? (filter as TransferFilter)
      : 'ALL',
    q: one(raw.q).trim().slice(0, MAX_QUERY),
    cursor: /^[0-9a-f-]{36}$/i.test(cursor) ? cursor : null,
  };
}

/** Builds a W04 URL keeping only non-default values. */
export function activityHref(params: Partial<ActivityParams>): string {
  const search = new URLSearchParams();
  if (params.filter && params.filter !== 'ALL') search.set('filter', params.filter);
  if (params.q) search.set('q', params.q);
  if (params.cursor) search.set('cursor', params.cursor);
  const query = search.toString();
  return query ? `/transfers?${query}` : '/transfers';
}
