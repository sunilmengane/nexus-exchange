// story: T3-01, T2-01 · Filter chips with counts + search, shared by the console lists (T02, T03).
// Server-rendered: chips are links with aria-current and search is a GET form, so every view has a
// URL and works without JavaScript.
import { t } from '@nexus/i18n';
import { cn } from '@nexus/ui';
import { Search } from 'lucide-react';
import NextLink from 'next/link';
import { listHref } from '../lib/list-params';

export interface Chip {
  value: string;
  label: string;
  count: number;
  /** The count stopped at a cap: shown as "200+". */
  capped?: boolean;
}

export function ListToolbar({
  path,
  chips,
  filter,
  q,
  searchLabel,
  chipsLabel,
}: {
  path: string;
  chips: readonly Chip[];
  filter: string;
  q: string;
  searchLabel: string;
  chipsLabel: string;
}) {
  return (
    <div className="mb-3.5 flex flex-wrap items-center gap-2.5">
      <nav aria-label={chipsLabel} className="flex-1">
        <ul className="flex flex-wrap gap-1.5">
          {chips.map((chip) => {
            const active = chip.value === filter;
            return (
              <li key={chip.value}>
                <NextLink
                  href={listHref(path, { filter: chip.value, q })}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold',
                    active ? 'bg-foreground text-background' : 'bg-card border',
                  )}
                >
                  {chip.label}
                  <span className={active ? 'opacity-75' : 'text-muted-foreground'}>
                    {chip.count.toLocaleString('en-GB')}
                    {chip.capped ? '+' : ''}
                  </span>
                </NextLink>
              </li>
            );
          })}
        </ul>
      </nav>
      <form action={path} method="get" role="search" className="w-full max-w-sm">
        {filter !== 'ALL' ? <input type="hidden" name="filter" value={filter} /> : null}
        <label htmlFor="list-q" className="sr-only">
          {searchLabel}
        </label>
        <div className="bg-card text-muted-foreground flex h-10 items-center gap-2 rounded-[10px] border px-3 focus-within:outline-3 focus-within:outline-ring">
          <Search className="size-4 shrink-0" aria-hidden="true" />
          <input
            id="list-q"
            type="search"
            name="q"
            defaultValue={q}
            maxLength={60}
            placeholder={searchLabel}
            className="text-foreground h-full w-full bg-transparent text-sm outline-none"
          />
          <button type="submit" className="text-primary text-sm font-semibold">
            {t('common.search')}
          </button>
        </div>
      </form>
    </div>
  );
}
