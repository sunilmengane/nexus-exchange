// shadcn/ui Badge with the mockup's tones (.c-ok / .c-pr / .c-bad / .c-wn / .c-mu / .c-vi).
import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn';

export const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap [&_svg]:size-3',
  {
    variants: {
      tone: {
        success: 'bg-tone-success-bg text-tone-success-fg',
        info: 'bg-tone-info-bg text-tone-info-fg',
        danger: 'bg-tone-danger-bg text-tone-danger-fg',
        warning: 'bg-tone-warning-bg text-tone-warning-fg',
        neutral: 'bg-tone-neutral-bg text-tone-neutral-fg',
        violet: 'bg-tone-violet-bg text-tone-violet-fg',
        count: 'bg-destructive text-destructive-foreground px-1.5 py-px text-[11px] font-bold',
      },
    },
    defaultVariants: { tone: 'neutral' },
  },
);

export type BadgeTone = NonNullable<VariantProps<typeof badgeVariants>['tone']>;

export function Badge({
  className,
  tone,
  ...props
}: ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
  return <span data-slot="badge" className={cn(badgeVariants({ tone }), className)} {...props} />;
}
