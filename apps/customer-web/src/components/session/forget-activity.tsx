'use client';
// story: C2-08 · BR-SE-01 · On the log-in page: the last activity time of the previous session is
// forgotten, so the idle guard of the next sign-in starts a new period instead of signing it out.
import { useEffect } from 'react';
import { forgetActivity } from './idle-guard';

export function ForgetActivity() {
  useEffect(() => {
    forgetActivity();
  }, []);
  return null;
}
