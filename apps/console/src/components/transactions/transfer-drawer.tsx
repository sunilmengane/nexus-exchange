'use client';
// story: T3-02 · screen: T02 drawer · "Clicking a row opens the transfer on the right without losing
// your place in the list" (mockup note). The panel is opened by `?transfer=<id>` so it has a URL;
// closing it (Escape, the scrim or the close button) goes back to the list URL, and focus returns
// to the row's link (WCAG 2.4.3).
import { t } from '@nexus/i18n';
import { SidePanel, StatusChip, type Tone } from '@nexus/ui';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';

export interface TransferDrawerProps {
  transferId: string;
  /** The list URL without `transfer`, keeping filter, search and page. */
  closeHref: string;
  title: string;
  subtitle?: string | undefined;
  status?: { label: string; tone: Tone } | undefined;
  children: ReactNode;
}

export function TransferDrawer({
  transferId,
  closeHref,
  title,
  subtitle,
  status,
  children,
}: TransferDrawerProps) {
  const router = useRouter();
  return (
    <SidePanel
      title={title}
      description={subtitle}
      aside={status ? <StatusChip tone={status.tone}>{status.label}</StatusChip> : null}
      closeLabel={t('common.close')}
      onClose={() => router.push(closeHref, { scroll: false })}
      returnFocus={() =>
        document.querySelector<HTMLElement>(`[data-transfer-link="${CSS.escape(transferId)}"]`)
      }
    >
      {children}
    </SidePanel>
  );
}
