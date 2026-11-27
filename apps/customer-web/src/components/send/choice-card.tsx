// story: C7-01, C7-07 · screen: W02 option cards (mockup recipient and payment-method tiles).
// A native radio input inside a label: arrow keys, Space and screen readers behave as for any radio
// group; the card only adds the mockup's styling (checked border, focus ring, disabled state).
// The title is the radio's name and the detail its description, so assistive tech announces
// "Debit card, radio … No card fee" rather than one run-together string.
import { cn } from '@nexus/ui';
import { useId, type ComponentProps, type ReactNode } from 'react';

export function ChoiceCard({
  leading,
  title,
  detail,
  className,
  ...input
}: Omit<ComponentProps<'input'>, 'type' | 'title'> & {
  leading?: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
}) {
  const id = useId();
  return (
    <label
      className={cn(
        'bg-card flex cursor-pointer items-center gap-3 rounded-xl border p-3 transition-colors',
        'hover:border-muted-foreground/40 has-checked:border-primary has-checked:bg-primary-soft',
        'has-focus-visible:outline-ring has-focus-visible:outline-3',
        'has-disabled:cursor-not-allowed has-disabled:opacity-55',
        className,
      )}
    >
      <input
        type="radio"
        className="sr-only"
        aria-labelledby={`${id}-title`}
        aria-describedby={detail ? `${id}-detail` : undefined}
        {...input}
      />
      {leading}
      <span className="min-w-0">
        <span id={`${id}-title`} className="block truncate font-semibold">
          {title}
        </span>
        {detail ? (
          <span id={`${id}-detail`} className="text-muted-foreground block text-[13px]">
            {detail}
          </span>
        ) : null}
      </span>
    </label>
  );
}
