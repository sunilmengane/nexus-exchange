'use client';
// story: T3-02 · 23 §1 · The mockup's right-hand drawer (tenant-console.html `.drawer`, 520px wide,
// full width on phones) for details over a list: transfer detail (T02), document detail (T12b).
// Radix Dialog: focus is trapped while open, Escape and the scrim close it, title and description
// name it for screen readers. Opened by the caller (usually from the URL) and closed via `onClose`.
import { X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import type { ReactNode } from 'react';

export interface SidePanelProps {
  title: ReactNode;
  /** Visible line under the title; also the dialog's accessible description. */
  description?: ReactNode;
  /** Shown beside the title, e.g. a status chip. */
  aside?: ReactNode;
  closeLabel: string;
  onClose: () => void;
  /**
   * Where focus goes after closing. Return the element to focus, or null to let Radix restore focus
   * to whatever opened the panel (WCAG 2.4.3).
   */
  returnFocus?: () => HTMLElement | null;
  children: ReactNode;
}

export function SidePanel({
  title,
  description,
  aside,
  closeLabel,
  onClose,
  returnFocus,
  children,
}: SidePanelProps) {
  return (
    <Dialog.Root
      defaultOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/30" />
        <Dialog.Content
          className="bg-background fixed inset-y-0 right-0 z-[75] flex w-full max-w-[520px] flex-col shadow-2xl outline-none"
          onCloseAutoFocus={(event) => {
            const target = returnFocus?.();
            if (target) {
              event.preventDefault();
              target.focus();
            }
          }}
          {...(description ? {} : { 'aria-describedby': undefined })}
        >
          <div className="flex items-start gap-3 border-b px-5 py-4">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-lg font-bold">{title}</Dialog.Title>
              {description ? (
                <Dialog.Description className="text-muted-foreground text-sm">
                  {description}
                </Dialog.Description>
              ) : null}
            </div>
            {aside}
            <Dialog.Close
              aria-label={closeLabel}
              className="hover:bg-muted focus-visible:ring-ring grid size-9 shrink-0 place-items-center rounded-md focus-visible:ring-2 focus-visible:outline-none"
            >
              <X className="size-[18px]" aria-hidden="true" />
            </Dialog.Close>
          </div>
          <div className="flex-1 overflow-auto px-5 py-4">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
