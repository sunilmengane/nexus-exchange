'use client';
// story: C2-08, C2-06 · screen: W01 (every signed-in page) · BR-SE-01 · WCAG 2.2.1, 2.4.3, 4.1.2
// Idle sign-out on the website: after `timeoutMinutes` without activity (security.sesscust_web, read
// from the API by the signed-in layout) the customer is logged out; 60 seconds before (C2-08) a
// modal warning offers "Stay signed in". Keyboard, pointer, scrolling and coming back to the tab
// count as activity, in any tab of the website (shared through localStorage), so a quiet background
// tab never logs out someone working in another. While the warning is open only an explicit choice
// dismisses it (Escape counts as "Stay signed in"). Background tabs may have their timers held back,
// so every check compares clock times rather than trusting a timer to have fired on time.
// The shared time outlives the tab: a tab reopened (or the browser restarted) after the timeout is
// signed out at once, before anything else happens. Opening a page inside the timeout counts as
// activity and starts the time when there is none (a new sign-in: the log-in page clears it with
// ForgetActivity, and signing out clears it). Frequent events (scroll, wheel) update this tab at
// once but share their time at most every SHARE_EVERY_MS. The API refuses an idle session too
// (identity.session_live, OQ-134).
import { t } from '@nexus/i18n';
import { AlertModal, Button } from '@nexus/ui';
import { useCallback, useEffect, useRef, useState } from 'react';

/** C2-08: the warning shows this long before sign-out. */
const WARNING_MS = 60_000;
/** Shared by the website's tabs: the time of the latest activity in any of them. */
export const ACTIVITY_KEY = 'nexus.session.lastActivity';

/** Activity is written for the other tabs at most this often (they lag by no more than this). */
export const SHARE_EVERY_MS = 5_000;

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

/** Forgets the shared time (signing out; the log-in page). */
export function forgetActivity() {
  try {
    localStorage.removeItem(ACTIVITY_KEY);
  } catch {
    // storage blocked: nothing was shared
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
  const lastShared = useRef(0);
  const form = useRef<HTMLFormElement>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);

  const signOut = useCallback(() => {
    if (done.current) return;
    done.current = true;
    clearTimeout(timer.current);
    forgetActivity();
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

  // `share`: write for the other tabs now (a choice in the warning, opening the page); otherwise at
  // most every SHARE_EVERY_MS.
  const active = useCallback(
    (share = false) => {
      const now = Date.now();
      lastActivity.current = now;
      if (share || now - lastShared.current >= SHARE_EVERY_MS) {
        lastShared.current = now;
        shareActivity(now);
      }
      warningOpen.current = false;
      setSecondsLeft(null);
      check();
    },
    [check],
  );
  const stay = useCallback(() => active(true), [active]);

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
      else if (!warningOpen.current) active(true);
      else check();
    };
    // A tab reopened after the timeout (the browser was closed, so no timer ran): sign out first.
    const stored = sharedActivity();
    if (stored && Date.now() - stored >= timeoutMs) signOut();
    else active(true);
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
        onEscape={stay}
        safeAction={
          <Button type="button" onClick={stay}>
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
