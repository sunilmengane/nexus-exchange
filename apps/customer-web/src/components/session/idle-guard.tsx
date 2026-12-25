'use client';
// story: C2-08, C2-06 · screen: W01 (every signed-in page) · BR-SE-01 · WCAG 2.2.1, 2.4.3, 4.1.2
// Idle sign-out on the website: after `timeoutMinutes` without activity (security.sesscust_web, read
// from the API by the signed-in layout) the customer is logged out; 60 seconds before (C2-08) a
// modal warning offers "Stay signed in". Keyboard, pointer, scrolling and coming back to the tab
// count as activity, in any tab of the website (shared through localStorage), so a quiet background
// tab never logs out someone working in another. While the warning is open only an explicit choice
// dismisses it. Background tabs may have their timers held back, so every check compares clock times
// rather than trusting a timer to have fired on time.
import { t } from '@nexus/i18n';
import { AlertModal, Button } from '@nexus/ui';
import { useCallback, useEffect, useRef, useState } from 'react';

/** C2-08: the warning shows this long before sign-out. */
const WARNING_MS = 60_000;
/** Shared by the website's tabs: the time of the latest activity in any of them. */
export const ACTIVITY_KEY = 'nexus.session.lastActivity';

const ACTIVITY_EVENTS = ['keydown', 'pointerdown', 'wheel', 'scroll', 'touchstart'] as const;

function sharedActivity(): number {
  try {
    return Number(localStorage.getItem(ACTIVITY_KEY)) || 0;
  } catch {
    return 0; // storage blocked: this tab keeps its own time
  }
}

function shareActivity(at: number) {
  try {
    localStorage.setItem(ACTIVITY_KEY, String(at));
  } catch {
    // storage blocked: the other tabs keep their own time
  }
}

export interface IdleGuardProps {
  timeoutMinutes: number;
  /** Test seam; by default the logout form below is submitted (POST /logout, reason idle). */
  onSignOut?: () => void;
}

export function IdleGuard({ timeoutMinutes, onSignOut }: IdleGuardProps) {
  const timeoutMs = timeoutMinutes * 60_000;
  const lastActivity = useRef(Date.now());
  const warningOpen = useRef(false);
  const done = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const form = useRef<HTMLFormElement>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);

  const signOut = useCallback(() => {
    if (done.current) return;
    done.current = true;
    clearTimeout(timer.current);
    if (onSignOut) onSignOut();
    else form.current?.requestSubmit();
  }, [onSignOut]);

  // Decides what is due now and sets one timer for the next point (warning, tick or sign-out).
  const check = useCallback(() => {
    clearTimeout(timer.current);
    if (done.current) return;
    lastActivity.current = Math.max(lastActivity.current, sharedActivity());
    const deadline = lastActivity.current + timeoutMs;
    const now = Date.now();
    if (now >= deadline) {
      signOut();
      return;
    }
    if (now >= deadline - WARNING_MS) {
      warningOpen.current = true;
      setSecondsLeft(Math.ceil((deadline - now) / 1000));
      timer.current = setTimeout(check, Math.min(1000, deadline - now));
      return;
    }
    if (warningOpen.current) {
      warningOpen.current = false;
      setSecondsLeft(null);
    }
    timer.current = setTimeout(check, deadline - WARNING_MS - now);
  }, [signOut, timeoutMs]);

  const active = useCallback(() => {
    const now = Date.now();
    lastActivity.current = now;
    shareActivity(now);
    warningOpen.current = false;
    setSecondsLeft(null);
    check();
  }, [check]);

  useEffect(() => {
    const onActivity = () => {
      if (!warningOpen.current) active();
    };
    const onStorage = (event: StorageEvent) => {
      // Another tab was used (or chose "Stay signed in"): its time counts here too.
      if (event.key === ACTIVITY_KEY) check();
    };
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      const deadline = Math.max(lastActivity.current, sharedActivity()) + timeoutMs;
      if (Date.now() >= deadline) signOut();
      else if (!warningOpen.current) active();
      else check();
    };
    lastActivity.current = Date.now();
    check();
    for (const name of ACTIVITY_EVENTS)
      window.addEventListener(name, onActivity, { passive: true });
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearTimeout(timer.current);
      for (const name of ACTIVITY_EVENTS) window.removeEventListener(name, onActivity);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [active, check, signOut, timeoutMs]);

  return (
    <>
      <form ref={form} action="/logout" method="post" hidden>
        <input type="hidden" name="reason" value="idle" />
      </form>
      <AlertModal
        open={secondsLeft !== null}
        title={t('session.idle.title')}
        description={t('session.idle.body', { seconds: String(secondsLeft ?? 0) })}
        safeAction={
          <Button type="button" onClick={active}>
            {t('session.idle.stay')}
          </Button>
        }
        otherActions={
          <Button type="button" variant="outline" onClick={signOut}>
            {t('session.idle.leave')}
          </Button>
        }
      />
    </>
  );
}
