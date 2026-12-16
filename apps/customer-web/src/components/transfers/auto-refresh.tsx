'use client';
// story: C11-02 · screen: M15 · re-reads the page every 3 s while the transfer can still move.
// Realtime Broadcast replaces the polling later (C14-01).
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

export const REFRESH_MS = 3_000;

export function AutoRefresh({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      // Nobody is looking at a hidden tab; the next tick after it shows catches up.
      if (!document.hidden) router.refresh();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [active, router]);
  return null;
}
