'use client';
// story: P19-05 · 23 §1 CountdownTimer · BR (quote lock, `limits.lock`, 15 min, CLAUDE.md rule 8)
// Shows mm:ss until `expiresAt` and calls onExpire once. Screen readers are not spammed every
// second: the visible text is aria-hidden and a polite live region speaks only on the minute and
// at expiry.
import { useEffect, useRef, useState, type ReactNode } from 'react';

export interface CountdownTimerProps {
  expiresAt: Date;
  /** Renders the remaining time, e.g. (t) => i18n "Rate locked for {time}". */
  children: (remaining: string, expired: boolean) => ReactNode;
  onExpire?: () => void;
  /** Injectable clock for tests and server-time alignment. */
  now?: () => number;
}

export function formatRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

export function CountdownTimer({
  expiresAt,
  children,
  onExpire,
  now = Date.now,
}: CountdownTimerProps) {
  const [remainingMs, setRemainingMs] = useState(() => expiresAt.getTime() - now());
  const expiredFired = useRef(false);
  const onExpireRef = useRef(onExpire);
  useEffect(() => {
    onExpireRef.current = onExpire;
  }, [onExpire]);

  useEffect(() => {
    expiredFired.current = false;
    const tick = () => {
      const left = expiresAt.getTime() - now();
      setRemainingMs(left);
      if (left <= 0 && !expiredFired.current) {
        expiredFired.current = true;
        onExpireRef.current?.();
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [expiresAt, now]);

  const expired = remainingMs <= 0;
  const text = formatRemaining(remainingMs);
  const announced =
    expired || Math.ceil(remainingMs / 1000) % 60 === 0 ? children(text, expired) : null;

  return (
    <>
      <span aria-hidden="true" className="tabular-nums">
        {children(text, expired)}
      </span>
      <span className="sr-only" aria-live="polite">
        {announced}
      </span>
    </>
  );
}
