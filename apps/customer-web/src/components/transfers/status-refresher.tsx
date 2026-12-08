'use client';
// story: C11-02 · screen: M15 · While a transfer is still moving, the page re-reads its status every
// few seconds (the payment outcome arrives by webhook, BR-PI-05). Realtime Broadcast replaces this
// polling with C14-01; it stops after two minutes so an idle tab does not keep asking.
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

const EVERY_MS = 3_000;
const FOR_MS = 120_000;

export function StatusRefresher({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const started = Date.now();
    const timer = window.setInterval(() => {
      if (Date.now() - started > FOR_MS) window.clearInterval(timer);
      else router.refresh();
    }, EVERY_MS);
    return () => window.clearInterval(timer);
  }, [active, router]);
  return null;
}
