'use client';
// story: C2-08 · 23 §1 · WCAG 2.2 AA · A centred modal that interrupts for a decision (the idle
// sign-out warning). Radix AlertDialog: role="alertdialog", aria-modal, focus trapped inside and
// returned on close, title and description name it for screen readers. A click outside never
// dismisses it. Escape does nothing either, unless the caller passes onEscape (the idle warning
// treats Escape as its safe choice, "Stay signed in"); so nobody leaves it by accident. Open and
// closed by the caller.
import { AlertDialog } from 'radix-ui';
import type { ReactNode } from 'react';

export interface AlertModalProps {
  open: boolean;
  title: ReactNode;
  /** The dialog's accessible description. */
  description: ReactNode;
  /** The safe choice (a Button): it gets focus when the dialog opens. */
  safeAction: ReactNode;
  /** Any other choices. */
  otherActions?: ReactNode;
  /** What Escape does: only ever the safe choice. Without it Escape does nothing. */
  onEscape?: () => void;
}

export function AlertModal({
  open,
  title,
  description,
  safeAction,
  otherActions,
  onEscape,
}: AlertModalProps) {
  return (
    <AlertDialog.Root open={open}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-[80] bg-black/40" />
        <AlertDialog.Content
          className="bg-card text-card-foreground fixed top-1/2 left-1/2 z-[85] grid w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 gap-3 rounded-2xl border p-6 shadow-2xl outline-none"
          onEscapeKeyDown={(event) => {
            event.preventDefault();
            onEscape?.();
          }}
        >
          <AlertDialog.Title className="text-lg font-bold">{title}</AlertDialog.Title>
          <AlertDialog.Description className="text-muted-foreground text-sm">
            {description}
          </AlertDialog.Description>
          <div className="mt-2 flex flex-wrap justify-end gap-2">
            {otherActions}
            {/* Radix focuses its Cancel on open; controlled here, so it closes nothing itself. */}
            <AlertDialog.Cancel asChild>{safeAction}</AlertDialog.Cancel>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
