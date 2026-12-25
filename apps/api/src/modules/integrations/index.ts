// story: P11-01 · The integrations module (08 §4, 12): provider ports and their adapters. Other
// modules use the ports, never a provider SDK (rule 9).
export { MockInProductionError, messagingPorts, type MessagingPorts } from './messaging';
export { DEFAULT_MOCK_OUTBOX_DIR, mockEmail, mockSms } from './mocks/mock-messaging';
export type { EmailMessage, EmailPort, SentMessage, SmsMessage, SmsPort } from './ports/messaging';
export { fxRatePort } from './fx-rates';
export { mockFxRates } from './mocks/mock-fx-rates';
export type { FxRate, FxRatePort, FxRates } from './ports/fx-rates';
export { mockNameEnquiry } from './mocks/mock-name-enquiry';
export { nameEnquiryPort } from './name-enquiry';
export type { NameEnquiryPort, NameEnquiryRequest, NameEnquiryResult } from './ports/name-enquiry';
export {
  PROVIDER_EVENT_RECEIVED,
  ingestProviderEvents,
  type IngestResult,
  type NormalisedProviderEvent,
  type WebhookSource,
} from './provider-events';
export {
  MOCK_BANKS,
  MOCK_OPEN_BANKING_PROVIDER,
  mockOpenBanking,
  mockOpenBankingOutcome,
  signMockOpenBankingWebhook,
} from './mocks/mock-open-banking';
export { openBankingPort } from './open-banking';
export {
  OpenBankingWebhookSignatureError,
  type OpenBankingBank,
  type OpenBankingPaymentRequest,
  type OpenBankingPaymentStarted,
  type OpenBankingPaymentStatus,
  type OpenBankingPort,
  type OpenBankingWebhookEvent,
} from './ports/open-banking';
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
  type CardRefundLookup,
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
export { documentPorts, type DocumentPorts } from './documents';
export {
  DEFAULT_MOCK_STORAGE_DIR,
  MOCK_STORAGE_ROUTE,
  isMockBucket,
  mockObjectStorage,
  type MockObjectStorage,
} from './mocks/mock-object-storage';
export { mockMalwareScan } from './mocks/mock-malware-scan';
export type {
  ObjectStoragePort,
  SignedUpload,
  StorageBucket,
  StoredObject,
} from './ports/object-storage';
export type { MalwareScanPort, ScanVerdict } from './ports/malware-scan';
export { screeningPort } from './screening';
export { mockScreening } from './mocks/screening';
export type { ScreeningPort, ScreeningRequest, ScreeningResult } from './ports/screening';
export { fxTradePort } from './fx-trade';
export { mockFxTrade } from './mocks/mock-fx-trade';
export type { FxTradePort, FxTradeRequest, FxTradeResult } from './ports/fx-trade';
export { payoutPort } from './payout';
export { MOCK_PAYOUT_PARTNER, mockPayout, type MockPayoutOptions } from './mocks/mock-payout';
export type { PayoutPort, PayoutRequest, PayoutStatus, PayoutSubmission } from './ports/payout';
export { refundToSourcePort } from './refund-to-source';
export { MOCK_REFUND_PROVIDER, mockRefundToSource } from './mocks/mock-refund-to-source';
export type {
  RefundLookup,
  RefundToSourcePort,
  RefundToSourceRequest,
  RefundToSourceResult,
} from './ports/refund-to-source';
export { accountsPort } from './accounts';
export { MOCK_ACCOUNTS_PROVIDER, mockAccounts, type MockAccounts } from './mocks/mock-accounts';
export type { AccountTransaction, AccountsPort } from './ports/accounts';
<<<<<<< HEAD
export { kycPort, type KycPortConfig } from './kyc';
export {
  MOCK_KYC_PROVIDER,
  isMockKyc,
  mockKyc,
  signMockKycWebhook,
  type MockKycPort,
  type SignedKycWebhook,
} from './mocks/mock-kyc';
export {
  KYC_LEVEL_BASIC,
  KycWebhookSignatureError,
  type KycAnswer,
  type KycCreateApplicantRequest,
  type KycDocumentImage,
  type KycEvent,
  type KycEventType,
  type KycPort,
  type KycResult,
} from './ports/kyc';
=======
export { breachedPasswordPort } from './breached-password';
export { mockBreachedPassword } from './mocks/mock-breached-password';
export type { BreachedPasswordPort } from './ports/breached-password';
>>>>>>> feat/C2-01-signup-api
