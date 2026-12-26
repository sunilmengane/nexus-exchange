// story: P9-04 · The kyc module (08 §4: kyc.*): what other modules and routes may use.
export {
  limitBreach,
  limitsFor,
  tierLimits,
  type LimitDeps,
  type LimitWindow,
  type LimitWindowName,
  type Limits,
  type SendUsage,
  type TierCaps,
} from './limits';
