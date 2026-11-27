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
