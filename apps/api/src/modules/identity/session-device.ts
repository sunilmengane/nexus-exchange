// story: C2-06 · 11 §3.2 GET /me/sessions · What a customer sees of each signed-in device: the browser
// and system by name and the kind of device, read from the session's user agent. Product names
// (Chrome, iOS) are shown as they are; anything unrecognised is null so the screen can say "Unknown
// device". The raw user agent never leaves the API.
export type DeviceType = 'DESKTOP' | 'MOBILE' | 'TABLET' | 'UNKNOWN';

export interface DeviceDescription {
  readonly browser: string | null;
  readonly os: string | null;
  readonly deviceType: DeviceType;
}

// Order matters: Edge, Opera and Chrome on iOS all also say "Chrome" or "Safari".
const BROWSERS: readonly [RegExp, string][] = [
  [/\bEdg(e|A|iOS)?\//, 'Edge'],
  [/\b(OPR|Opera)\//, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(Firefox|FxiOS)\//, 'Firefox'],
  [/\b(Chrome|CriOS|Chromium)\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*\bSafari\//, 'Safari'],
];

const SYSTEMS: readonly [RegExp, string][] = [
  [/\biPad\b/, 'iPadOS'],
  [/\b(iPhone|iPod)\b/, 'iOS'],
  [/\bAndroid\b/, 'Android'],
  [/\bWindows NT\b/, 'Windows'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bMac OS X\b/, 'macOS'],
  [/\bLinux\b/, 'Linux'],
];

const match = (ua: string, table: readonly [RegExp, string][]) =>
  table.find(([pattern]) => pattern.test(ua))?.[1] ?? null;

function deviceTypeOf(ua: string, os: string | null): DeviceType {
  if (os === 'iPadOS' || /\bTablet\b/.test(ua)) return 'TABLET';
  if (os === 'iOS') return 'MOBILE';
  // Android phones say "Mobile"; Android tablets do not.
  if (os === 'Android') return /\bMobile\b/.test(ua) ? 'MOBILE' : 'TABLET';
  return os ? 'DESKTOP' : 'UNKNOWN';
}

export function describeDevice(userAgent: string | null): DeviceDescription {
  if (!userAgent) return { browser: null, os: null, deviceType: 'UNKNOWN' };
  const os = match(userAgent, SYSTEMS);
  return { browser: match(userAgent, BROWSERS), os, deviceType: deviceTypeOf(userAgent, os) };
}
