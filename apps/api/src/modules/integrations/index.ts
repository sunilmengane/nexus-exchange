// story: P11-01 · The integrations module (08 §4, 12): provider ports and their adapters. Other
// modules use the ports, never a provider SDK (rule 9).
export { MockInProductionError, messagingPorts, type MessagingPorts } from './messaging';
export { DEFAULT_MOCK_OUTBOX_DIR } from './mocks/mock-messaging';
export type { EmailMessage, EmailPort, SentMessage, SmsMessage, SmsPort } from './ports/messaging';
export { fxRatePort } from './fx-rates';
export { mockFxRates } from './mocks/mock-fx-rates';
export type { FxRate, FxRatePort, FxRates } from './ports/fx-rates';
export { mockNameEnquiry } from './mocks/mock-name-enquiry';
export { nameEnquiryPort } from './name-enquiry';
export type { NameEnquiryPort, NameEnquiryRequest, NameEnquiryResult } from './ports/name-enquiry';
export { cardPort, type CardPortConfig } from './card';
export {
  MOCK_CARD_PROVIDER,
  mockCard,
  mockCardChallengeOutcome,
  mockCardChargeback,
  mockCardTokenise,
  signMockCardWebhook,
} from './mocks/mock-card';
export {
  CardWebhookSignatureError,
  type CardDetails,
  type CardFunding,
  type CardPaymentRequest,
  type CardPaymentResult,
  type CardPaymentStatus,
  type CardPort,
  type CardRefundRequest,
  type CardRefundResult,
  type CardWebhookEvent,
} from './ports/card';
export { companyRegistryPort } from './company-registry';
export { mockCompanyRegistry } from './mocks/mock-company-registry';
export type {
  CompanyRegistryPort,
  RegistryCompany,
  RegistryOfficer,
  RegistryOwner,
  RegistrySearchHit,
} from './ports/company-registry';
