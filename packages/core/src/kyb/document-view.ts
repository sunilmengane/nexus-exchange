// story: C4-12, C4-13 · 07 §8 · rule 12 · How a document's state reads to the business (B03, B04).
// A rejected or infected file reads the same, "needs a new file", with no reviewer reason.
import type { DocumentStatus } from '../state-machines/document';

export type CustomerDocumentLabel =
  'checking' | 'received' | 'accepted' | 'needsNewFile' | 'expired';

export interface CustomerDocumentView {
  readonly label: CustomerDocumentLabel;
  readonly tone: 'success' | 'info' | 'warning' | 'neutral';
  /** The checklist item counts as provided for submitting (C4-05). */
  readonly provided: boolean;
}

const VIEW: Readonly<Record<DocumentStatus, CustomerDocumentView>> = {
  UPLOADED: { label: 'checking', tone: 'info', provided: false },
  SCANNING: { label: 'checking', tone: 'info', provided: false },
  INFECTED: { label: 'needsNewFile', tone: 'warning', provided: false },
  PENDING_REVIEW: { label: 'received', tone: 'info', provided: true },
  APPROVED: { label: 'accepted', tone: 'success', provided: true },
  REJECTED: { label: 'needsNewFile', tone: 'warning', provided: false },
  EXPIRED: { label: 'expired', tone: 'warning', provided: false },
  SUPERSEDED: { label: 'checking', tone: 'neutral', provided: false },
};

export function customerDocumentView(status: DocumentStatus): CustomerDocumentView {
  return VIEW[status];
}

/** Today's date in London (YYYY-MM-DD), the calendar BR-KYB-10 dates are checked against. */
export function londonDate(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}
