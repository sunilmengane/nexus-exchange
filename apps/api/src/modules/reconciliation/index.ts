// story: P13-01, P13-02 · The reconciliation module (08 §4: recon.*; uses ledger and integrations).
// A platform module (OQ-63): it runs on the app_platform pool only.
export type { ReconActor } from './actor';
export {
  BREAK_ACTIONS,
  BREAK_TYPES,
  OVERRIDE_REASONS,
  type BreakAction,
  type BreakResolution,
  type BreakType,
  type BreakView,
  type OpenedBreak,
  type OverrideReason,
} from './breaks';
export { matchStatement, type MatchOptions, type MatchSummary } from './matching';
export {
  bankToday,
  fetchStatement,
  findSource,
  importStatement,
  type ImportResult,
  type StatementInput,
  type StatementSource,
} from './statements';
export {
  listBreaks,
  postBreakToSuspense,
  type BreakListQuery,
  type SuspenseOptions,
} from './suspense';
