// story: P4-04 · screen: T02 drawer · The `actions` entries the payout form serves, as the API names
// them. A plain module, not the 'use client' form: a server component that imports a value from a
// client module gets a client reference, not the array (Next.js), so the list lives here.
export const PAYOUT_ACTION_KINDS = ['RETRY_PAYOUT', 'REBOOK_FX', 'PAYOUT_NOT_FOUND'] as const;
export type PayoutActionKind = (typeof PAYOUT_ACTION_KINDS)[number];
