// story: C2-06, C2-08 · 11 §3.2 GET/DELETE /me/sessions · BR-SE-01 · The devices the customer is
// signed in on, and the website's idle sign-out time, from the API with their own access token.
// Without NEXUS_API_URL (local work without the API, unit tests) sample sessions. If the time cannot
// be read, the platform default of security.sesscust_web applies: the guard is never left off.
import { SETTINGS } from '@nexus/core';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { callApi } from './recipients-source';

const sessionSchema = z.object({
  id: z.uuid(),
  current: z.boolean(),
  browser: z.string().nullable(),
  os: z.string().nullable(),
  deviceType: z.enum(['DESKTOP', 'MOBILE', 'TABLET', 'UNKNOWN']),
  createdAt: z.iso.datetime(),
  lastActiveAt: z.iso.datetime(),
  actions: z.array(z.enum(['END'])),
});
const listSchema = z.object({
  idleTimeoutMinutes: z.number().int().positive(),
  data: z.array(sessionSchema),
});

export type CustomerSession = z.infer<typeof sessionSchema>;
export type SessionList = z.infer<typeof listSchema>;

const DEFAULT_IDLE_MINUTES = SETTINGS['security.sesscust_web'].default;

const SAMPLE: SessionList = {
  idleTimeoutMinutes: DEFAULT_IDLE_MINUTES,
  data: [
    {
      id: '00000000-0000-4000-8000-0000000000a1',
      current: true,
      browser: 'Chrome',
      os: 'Windows',
      deviceType: 'DESKTOP',
      createdAt: '2026-12-24T08:30:00Z',
      lastActiveAt: '2026-12-25T09:40:00Z',
      actions: [],
    },
    {
      id: '00000000-0000-4000-8000-0000000000a2',
      current: false,
      browser: 'Safari',
      os: 'iOS',
      deviceType: 'MOBILE',
      createdAt: '2026-12-20T18:05:00Z',
      lastActiveAt: '2026-12-24T21:15:00Z',
      actions: ['END'],
    },
  ],
};

export async function listSessions(): Promise<SessionList> {
  if (!process.env.NEXUS_API_URL) return SAMPLE;
  const res = await callApi('/v1/me/sessions');
  if (res.status === 401) redirect('/login?ended=1');
  if (!res.ok) throw new Error(`/v1/me/sessions answered ${res.status}`);
  return listSchema.parse(await res.json());
}

/** BR-SE-01: minutes without activity before the website logs the customer out. */
export async function getIdleTimeoutMinutes(): Promise<number> {
  if (!process.env.NEXUS_API_URL) return DEFAULT_IDLE_MINUTES;
  try {
    const res = await callApi('/v1/me/sessions');
    if (!res.ok) return DEFAULT_IDLE_MINUTES;
    const parsed = listSchema.safeParse(await res.json());
    return parsed.success ? parsed.data.idleTimeoutMinutes : DEFAULT_IDLE_MINUTES;
  } catch {
    return DEFAULT_IDLE_MINUTES; // the API unreachable: still log out after the default
  }
}

/** True when the API ended the session (204). */
export async function endSessionById(id: string): Promise<boolean> {
  if (!z.uuid().safeParse(id).success) return false;
  if (!process.env.NEXUS_API_URL) return true;
  return (await callApi(`/v1/me/sessions/${id}`, { method: 'DELETE' })).ok;
}

/** "Log out everywhere": every session, this one too. */
export async function endEverySession(): Promise<boolean> {
  if (!process.env.NEXUS_API_URL) return true;
  return (await callApi('/v1/me/sessions', { method: 'DELETE' })).ok;
}
