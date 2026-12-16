// story: C4-12, T16-02 · rule 3 · 07 §8 · BR-DOC-01 · Document status transitions and their events:
//   UPLOADED -> SCANNING -> INFECTED -> REJECTED  |  SCANNING -> PENDING_REVIEW -> APPROVED | REJECTED;
//   APPROVED -> EXPIRED. A new version starts the document again at UPLOADED (newVersionAllowed);
//   the old version stays, read-only and superseded (BR-DOC-01). Mirrored by document.document_guard.
import { AppError } from '../errors';

export const DOCUMENT_STATUSES = [
  'UPLOADED',
  'SCANNING',
  'INFECTED',
  'PENDING_REVIEW',
  'APPROVED',
  'REJECTED',
  'EXPIRED',
  'SUPERSEDED',
] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

const TRANSITIONS = {
  'UPLOADED>SCANNING': 'document.scan_started',
  'SCANNING>INFECTED': 'document.infected',
  'SCANNING>PENDING_REVIEW': 'document.clean',
  'INFECTED>REJECTED': 'document.rejected',
  'PENDING_REVIEW>APPROVED': 'document.approved',
  'PENDING_REVIEW>REJECTED': 'document.rejected',
  'APPROVED>EXPIRED': 'document.expired',
} as const satisfies Partial<Record<`${DocumentStatus}>${DocumentStatus}`, string>>;

type TransitionKey = keyof typeof TRANSITIONS;

export interface DocumentTransition {
  readonly from: DocumentStatus;
  readonly to: DocumentStatus;
  readonly event: (typeof TRANSITIONS)[TransitionKey];
}

export function canTransitionDocument(from: DocumentStatus, to: DocumentStatus): boolean {
  return Object.hasOwn(TRANSITIONS, `${from}>${to}`);
}

export function documentTransition(from: DocumentStatus, to: DocumentStatus): DocumentTransition {
  const key = `${from}>${to}`;
  if (!Object.hasOwn(TRANSITIONS, key)) throw new AppError('INVALID_STATE_TRANSITION');
  return { from, to, event: TRANSITIONS[key as TransitionKey] };
}

/** A new version may be uploaded once the current one has been scanned. */
export function newVersionAllowed(current: DocumentStatus): boolean {
  return current !== 'UPLOADED' && current !== 'SCANNING';
}

/** Event written when a new version is uploaded (not a status transition). */
export const DOCUMENT_VERSION_ADDED_EVENT = 'document.version_added';
