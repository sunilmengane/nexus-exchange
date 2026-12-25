// story: T3-03 · OQ-81 · The cookie the panel sets on each background re-read, and the page reads to
// tell the API "this is a background re-read". A plain module, not the 'use client' panel: a server
// component that imports a value from a client module gets a client reference, not the string
// (Next.js), so the page could not read the cookie by that name.
export const BACKGROUND_COOKIE = 'nx-bg-refresh';
