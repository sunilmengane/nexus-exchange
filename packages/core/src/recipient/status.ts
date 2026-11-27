// story: C6-01, C7-05 · 07 §7 · CLAUDE.md rule 12 (customers never see compliance reasons)
// Recipient states mirrored from 07 §7 and how each is shown to the customer. Only verified or
// active recipients can be paid (C7-05: "confirm saved verified account; mismatch blocks").

export const RECIPIENT_STATUSES = [
  'DRAFT',
  'PENDING_VERIFICATION',
  'VERIFIED',
  'UNVERIFIED',
  'NAME_MISMATCH',
  'PENDING_APPROVAL',
  'ACTIVE',
  'BLOCKED',
  'DELETED',
] as const;

export type RecipientStatus = (typeof RECIPIENT_STATUSES)[number];

/** i18n keys (`recipient.status.*`) for the customer-facing labels. */
export type CustomerRecipientLabel =
  | 'draft'
  | 'beingChecked'
  | 'verified'
  | 'notVerified'
  | 'nameMismatch'
  | 'awaitingApproval'
  | 'unavailable';

export interface CustomerRecipientView {
  readonly label: CustomerRecipientLabel;
  readonly tone: 'success' | 'info' | 'danger' | 'warning' | 'neutral';
  /** Money can be sent to this recipient now. */
  readonly canSend: boolean;
}

const view = (
  label: CustomerRecipientLabel,
  tone: CustomerRecipientView['tone'],
  canSend = false,
): CustomerRecipientView => ({ label, tone, canSend });

// Rule 12: BLOCKED (a sanctions outcome) and DELETED both read "Unavailable" with the same tone,
// so nothing shown to the customer reveals a compliance decision.
const CUSTOMER_VIEW: Readonly<Record<RecipientStatus, CustomerRecipientView>> = {
  DRAFT: view('draft', 'neutral'),
  PENDING_VERIFICATION: view('beingChecked', 'warning'),
  VERIFIED: view('verified', 'success', true),
  UNVERIFIED: view('notVerified', 'warning'),
  NAME_MISMATCH: view('nameMismatch', 'danger'),
  PENDING_APPROVAL: view('awaitingApproval', 'warning'),
  ACTIVE: view('verified', 'success', true),
  BLOCKED: view('unavailable', 'neutral'),
  DELETED: view('unavailable', 'neutral'),
};

export function isRecipientStatus(value: string): value is RecipientStatus {
  return (RECIPIENT_STATUSES as readonly string[]).includes(value);
}

export function customerRecipientView(status: RecipientStatus): CustomerRecipientView {
  return CUSTOMER_VIEW[status];
}
