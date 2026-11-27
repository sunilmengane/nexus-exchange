'use client';
// story: P19-05 · 23 §1 MoneyInput "(with currency, minor units, locale)" · BR-MN-01
// The field keeps what the person typed; the parent receives exact minor units (or null when the
// text is not a valid amount). Nothing is rounded or coerced through a JS number.
import { parseAmountInput, type CurrencyCode } from '@nexus/core';
import { useId, type ComponentProps } from 'react';
import { cn } from '../lib/cn';

export interface MoneyInputProps extends Omit<
  ComponentProps<'input'>,
  'value' | 'onChange' | 'type' | 'inputMode' | 'prefix'
> {
  currency: CurrencyCode;
  /** The text in the field, controlled by the parent. */
  value: string;
  onValueChange: (text: string, minor: bigint | null) => void;
  /** Currency symbol shown before the number, e.g. "£". */
  symbol?: string;
  /** Error message (from i18n) shown when the text is not a valid amount. */
  invalidMessage?: string;
  /** Read-only result field, e.g. the amount the recipient gets. */
  readOnlyTone?: 'success';
}

export function MoneyInput({
  currency,
  value,
  onValueChange,
  symbol,
  invalidMessage,
  readOnlyTone,
  readOnly,
  className,
  id,
  ...props
}: MoneyInputProps) {
  const generated = useId();
  const inputId = id ?? generated;
  const errorId = `${inputId}-error`;
  const invalid = value.trim() !== '' && parseAmountInput(value, currency) === null;

  return (
    <div>
      <div
        className={cn(
          'bg-card flex h-14 items-center gap-2 rounded-[10px] border border-input px-3 focus-within:outline-3 focus-within:outline-ring',
          invalid && 'border-destructive',
          readOnlyTone === 'success' && 'bg-tone-success-bg/60',
          className,
        )}
      >
        {symbol ? (
          <span className="text-muted-foreground font-semibold" aria-hidden="true">
            {symbol}
          </span>
        ) : null}
        <input
          id={inputId}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          value={value}
          readOnly={readOnly}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid && invalidMessage ? errorId : undefined}
          onChange={(event) =>
            onValueChange(event.target.value, parseAmountInput(event.target.value, currency))
          }
          className={cn(
            'h-full w-full min-w-0 bg-transparent text-xl font-bold tabular-nums outline-none',
            readOnlyTone === 'success' && 'text-tone-success-fg',
          )}
          {...props}
        />
        <span className="text-muted-foreground text-sm font-semibold">{currency}</span>
      </div>
      {invalid && invalidMessage ? (
        <p id={errorId} role="alert" className="text-destructive mt-1 text-xs font-medium">
          {invalidMessage}
        </p>
      ) : null}
    </div>
  );
}
