// story: P9-01 · The kyc module (08 §4: kyc.*): what other modules, routes and the worker may use.
export {
  applicantFor,
  lockApplicant,
  moveApplicant,
  registerWithProvider,
  startApplicant,
  type Applicant,
} from './applicants';
export {
  copyApplicantDocuments,
  kycWebhookSource,
  onKycEvent,
  providerAnswerDecision,
  type CopyDeps,
  type CopyTarget,
  type KycDecide,
  type KycEventDeps,
  type KycEventOutcome,
} from './webhook';
