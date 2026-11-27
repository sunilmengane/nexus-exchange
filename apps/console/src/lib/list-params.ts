// story: T3-01, T3-02, T2-01 · Console list URL parameters, validated: anything unexpected falls back to a
// safe default instead of reaching the API.
const MAX_QUERY = 60;
const CURSOR = /^[0-9a-f-]{36}$/i;

export interface ListQuery<F extends string> {
  filter: F | 'ALL';
  q: string;
  cursor: string | null;
}

type Raw = Record<string, string | string[] | undefined>;

export function parseListQuery<F extends string>(raw: Raw, filters: readonly F[]): ListQuery<F> {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
  const filter = one(raw.filter);
  const cursor = one(raw.cursor);
  return {
    filter: (filters as readonly string[]).includes(filter) ? (filter as F) : 'ALL',
    q: one(raw.q).trim().slice(0, MAX_QUERY),
    cursor: CURSOR.test(cursor) ? cursor : null,
  };
}

/** An id from the URL (e.g. `?transfer=`), or null when it is missing or not a UUID. */
export function parseId(value: string | string[] | undefined): string | null {
  const id = (Array.isArray(value) ? value[0] : value) ?? '';
  return CURSOR.test(id) ? id : null;
}

/** Builds a list URL keeping only non-default values; `open` adds e.g. `transfer=<id>` (T3-02). */
export function listHref(
  path: string,
  query: Partial<ListQuery<string>>,
  open?: { key: string; id: string },
): string {
  const search = new URLSearchParams();
  if (query.filter && query.filter !== 'ALL') search.set('filter', query.filter);
  if (query.q) search.set('q', query.q);
  if (query.cursor) search.set('cursor', query.cursor);
  if (open) search.set(open.key, open.id);
  const qs = search.toString();
  return qs ? `${path}?${qs}` : path;
}
