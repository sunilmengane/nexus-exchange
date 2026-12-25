'use client';
// story: T3-03 · screen: T02 drawer · Re-reads the open transfer every 3 s until it is finished
// (delivered, refunded or closed), so a released hold is seen moving on to the bank without F5, and
// gives up after 10 minutes. Client state (a half-typed release reason) survives router.refresh().
// Realtime Broadcast replaces the polling later (C14-01).
// Each tick first sets a short-lived cookie naming the transfer, which the page reads to tell the
// API "this is a background re-read" (OQ-81): the API still audits the first look at a transfer.
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { BACKGROUND_COOKIE } from './panel-refresh-cookie';

export const PANEL_REFRESH_MS = 3_000;
export const PANEL_REFRESH_GIVE_UP_MS = 10 * 60_000;

export function PanelRefresh({ active, transferId }: { active: boolean; transferId: string }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const startedAt = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - startedAt >= PANEL_REFRESH_GIVE_UP_MS) {
        clearInterval(timer);
        return;
      }
      // Nobody is looking at a hidden tab; the first tick after it shows catches up.
      if (document.hidden) return;
      document.cookie = `${BACKGROUND_COOKIE}=${transferId}; path=/; max-age=10; samesite=lax`;
      router.refresh();
    }, PANEL_REFRESH_MS);
    return () => clearInterval(timer);
  }, [active, transferId, router]);
  return null;
}
