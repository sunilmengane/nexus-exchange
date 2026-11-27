// shadcn/ui Input, Label and a native Select styled to the mockups (38px fields, 10px radius).
// Native <select> keeps full keyboard and screen-reader support with no extra primitives.
import { Label as LabelPrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn';

const field =
  'bg-card text-foreground placeholder:text-muted-foreground h-[38px] w-full rounded-[10px] border border-input px-3 text-sm aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-50';

export function Input({ className, type = 'text', ...props }: ComponentProps<'input'>) {
  return <input data-slot="input" type={type} className={cn(field, className)} {...props} />;
}

export function Select({ className, ...props }: ComponentProps<'select'>) {
  return <select data-slot="select" className={cn(field, 'pr-8', className)} {...props} />;
}

export function Label({ className, ...props }: ComponentProps<typeof LabelPrimitive.Root>) {
  return (
    <LabelPrimitive.Root
      data-slot="label"
      className={cn('text-muted-foreground mb-1.5 block text-[12.5px] font-semibold', className)}
      {...props}
    />
  );
}

export function FieldHint({ className, ...props }: ComponentProps<'p'>) {
  return <p className={cn('text-muted-foreground mt-1 text-xs', className)} {...props} />;
}

export function FieldError({ className, ...props }: ComponentProps<'p'>) {
  return (
    <p
      role="alert"
      className={cn('text-destructive mt-1 text-xs font-medium', className)}
      {...props}
    />
  );
}
