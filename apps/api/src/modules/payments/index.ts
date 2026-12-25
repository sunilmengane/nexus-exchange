// story: P6-01, C8-02 · The payments module (08 §4: payment.*): payment intents and saved cards.
// Other modules use these exports and the payment.* outbox events, never the tables (rule 13).
export { CARD_FIELD, deleteCard, listCards, type SavedCard } from './cards';
export {
  startCardPayment,
  type CardChoice,
  type CardPaymentInput,
  type CardPaymentOutcome,
  type CardPaymentSettings,
} from './card-payment';
export { assertReturnUrlAllowed, type ReturnUrlPolicy } from './return-url';
export { applyCardEvent, intentTenant, type CardEventResult } from './card-events';
export {
  capturedAfterCancel,
  hasLivePayment,
  paymentCard,
  paymentFacts,
  pendingChallenge,
  type PaymentFacts,
} from './queries';
export {
  CARD_CHECK_EVENT,
  CARD_STARTED_EVENT,
  checkUnconfirmedCardPayment,
  scheduleCardCheck,
  type CardCheckDeps,
  type CardCheckEvent,
} from './card-check';
export {
  processCardProviderEvent,
  type CardWebhookDeps,
  type ProviderEventMessage,
} from './card-webhook';
export { markIntentRefundWithdrawn, markIntentRefunded, markIntentRefunding } from './intent-moves';
export { cancelOpenPayments, type CancelledPayments } from './cancel-payments';
export {
  attachApproval,
  getRefund,
  insertRefund,
  moveRefund,
  openRefund,
  refundByReference,
  refundReference,
  refundedSoFar,
  retryFailedRefund,
  setRefundRate,
  bumpRefundChecks,
  type NewRefund,
  type RefundInitiator,
  type RefundKind,
  type RefundMethod,
  type RefundPatch,
  type RefundRecord,
} from './refund-store';
export {
  askProvider,
  callProvider,
  sourcePayment,
  type ProviderAnswer,
  type ProviderOutcome,
  type RefundPorts,
} from './refund-provider';
