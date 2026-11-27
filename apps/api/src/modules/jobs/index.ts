// story: P19-03 · The jobs module (08 §4: jobs.*): what other code may use. Outbox, processed
// events and queue workers arrive with P22-03.
export {
  IDEMPOTENCY_LOCK_SECONDS,
  createIdempotencyStore,
  type ClaimResult,
  type IdempotencyDb,
  type IdempotencyStore,
  type IdempotentRequest,
} from './idempotency-store';
