// story: P19-05, T1-01 · Shared by customer-web and console. Display helpers for dates and greetings. All wording comes from i18n; the platform
// clock zone is Europe/London (UK principal, 15 §1) until per-customer time zones exist.
import { t, type MessageKey } from './translate';

const ZONE = 'Europe/London';
const LOCALE = 'en-GB';

function londonParts(date: Date) {
  const parts = new Intl.DateTimeFormat(LOCALE, {
    timeZone: ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '';
  return { day: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) };
}

/** "Good morning/afternoon/evening, {name}" by the hour in London. */
export function greetingKey(now: Date): MessageKey {
  const { hour } = londonParts(now);
  if (hour < 12) return 'common.greeting.morning';
  if (hour < 18) return 'common.greeting.afternoon';
  return 'common.greeting.evening';
}

/** "Thursday 26 November" */
export function formatLongDate(date: Date): string {
  return new Intl.DateTimeFormat(LOCALE, {
    timeZone: ZONE,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  }).format(date);
}

/** "Today 14:02" for today in London, otherwise "24 Nov". */
export function formatWhen(iso: string, now: Date): string {
  const at = new Date(iso);
  if (londonParts(at).day === londonParts(now).day) {
    const time = new Intl.DateTimeFormat(LOCALE, {
      timeZone: ZONE,
      hour: '2-digit',
      minute: '2-digit',
    }).format(at);
    return t('common.todayAt', { time });
  }
  return new Intl.DateTimeFormat(LOCALE, { timeZone: ZONE, day: 'numeric', month: 'short' }).format(
    at,
  );
}

/** "Mar 2025" (T03 joined column, T04 "customer since"). */
export function formatMonthYear(iso: string): string {
  return new Intl.DateTimeFormat(LOCALE, {
    timeZone: ZONE,
    month: 'short',
    year: 'numeric',
  }).format(new Date(iso));
}

/** "16 Dec, 14:06": an exact moment (C11-02 expected by, C11-03 receipt). */
export function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat(LOCALE, {
    timeZone: ZONE,
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

/** "4 Sep 2025" */
export function formatShortDate(iso: string): string {
  return new Intl.DateTimeFormat(LOCALE, {
    timeZone: ZONE,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(iso));
}

/** Country name for an ISO 3166-1 alpha-2 code, e.g. "GB" -> "United Kingdom". */
export function formatRegion(code: string): string {
  return new Intl.DisplayNames([LOCALE], { type: 'region' }).of(code) ?? code;
}
