// story: P19-05 · 23 §1 (MoneyInput, RateDisplay, QuoteBreakdown) · BR-MN-01..04 · CLAUDE.md rule 1
// Amounts are bigint minor units or their JSON string form; formatting goes through @nexus/core.
import { formatMoney, formatRate, toMinor, type CurrencyCode } from '@nexus/core';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

export interface MoneyProps {
  /** Minor units as bigint, or the API's string form ("30000"). */
  minor: bigint | string;
  currency: CurrencyCode;
  locale?: string;
  className?: string | undefined;
}

/** An amount, e.g. "£4,820.55", with tabular figures so columns line up. */
export function MoneyText({ minor, currency, locale, className }: MoneyProps) {
  return (
    <span className={cn('tabular-nums', className)}>
      {formatMoney({ minor: toMinor(minor), currency }, locale)}
    </span>
  );
}

/**
 * The customer rate (BR-MN-04): NGN per GBP with 2 decimals, major pairs with 4.
 * `children` receives the formatted rate so the sentence around it stays an i18n message.
 */
export function RateDisplay({
  rate,
  decimals,
  locale,
  className,
  children,
}: {
  rate: string;
  decimals: number;
  locale?: string;
  className?: string | undefined;
  children: (formattedRate: string) => ReactNode;
}) {
  return (
    <span className={cn('tabular-nums', className)}>
      {children(formatRate(rate, decimals, locale))}
    </span>
  );
}

export interface BreakdownRow {
  id: string;
  label: ReactNode;
  value: ReactNode;
}

/** Quote lines (you send, fee, rate) and the total to pay (mockup .kv list on W02). */
export function QuoteBreakdown({
  rows,
  totalLabel,
  totalValue,
  className,
}: {
  rows: readonly BreakdownRow[];
  totalLabel: ReactNode;
  totalValue: ReactNode;
  className?: string | undefined;
}) {
  return (
    <dl className={cn('text-[13.5px]', className)}>
      {rows.map((row) => (
        <div key={row.id} className="flex justify-between gap-3 border-b py-2.5">
          <dt className="text-muted-foreground">{row.label}</dt>
          <dd className="text-right font-semibold tabular-nums">{row.value}</dd>
        </div>
      ))}
      <div className="flex items-baseline justify-between gap-3 pt-3 text-base">
        <dt className="font-bold">{totalLabel}</dt>
        <dd className="text-right text-xl font-bold tabular-nums">{totalValue}</dd>
      </div>
    </dl>
  );
}
