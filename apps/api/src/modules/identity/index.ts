// story: T2-01 · The identity module (08 §4: identity.*): what other modules may use. Accounts,
// roles and authentication live in http/auth.ts and the identity migrations.
export {
  accountContactForMessage,
  accountEmailForMessage,
  accountIdsWithEmail,
  maskedAccountContact,
  maskedEmails,
  type AccountContact,
} from './emails';
export { loginAlias, normaliseLoginEmail } from './login-alias';
export {
  deactivateAccount,
  type DeactivateAccountInput,
  type DeactivatedAccount,
} from './deactivate-account';
export {
  STEP_UP_METHODS,
  createStepUp,
  type StepUpChallenge,
  type StepUpDeps,
  type StepUpMethod,
  type StepUpService,
  type StepUpSummary,
  type VerifyOutcome,
} from './step-up';
export { platformStaffHolds } from './platform-staff';
export {
  endAllMySessions,
  endMySession,
  listMySessions,
  type CustomerSession,
} from './customer-sessions';
export type { DeviceType } from './session-device';
