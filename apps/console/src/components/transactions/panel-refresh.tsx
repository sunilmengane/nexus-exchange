'use client';
// story: T3-03 · screen: T02 drawer · Re-reads the open transfer every 3 s until it is finished
// (delivered, refunded or closed), so a released hold is seen moving on to the bank without F5.
// Client state (a half-typed release reason) survives router.refresh(). Realtime Broadcast replaces
// the polling later (C14-01).
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

export const PANEL_REFRESH_MS = 3_000;

export function PanelRefresh({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      // Nobody is looking at a hidden tab; the first tick after it shows catches up.
      if (!document.hidden) router.refresh();
    }, PANEL_REFRESH_MS);
    return () => clearInterval(timer);
  }, [active, router]);
  return null;
}
