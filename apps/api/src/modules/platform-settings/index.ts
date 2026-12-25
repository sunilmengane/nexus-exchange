// story: P21-01 · The platform-settings module (08 §4: platform.setting, platform.setting_change):
// what other modules and routes may use. Tenant code asks this module; it never reads the tables.
export { createPlatformSettingsLoader, type SettingsDb } from './loader';
export {
  SETTINGS_CACHE_TTL_MS,
  createSettingsService,
  type SettingIssue,
  type SettingsService,
  type SettingsServiceOptions,
  type StoredSetting,
} from './settings-service';
export {
  APPROVAL_KINDS,
  approvalOpen,
  createApprovalService,
  type ApprovalActor,
  type ApprovalDb,
  type ApprovalKind,
  type ApprovalRef,
  type ApprovalRequest,
  type ApprovalService,
  type NewApprovalRequest,
} from './approval-service';
export {
  ALL_ENTITLED,
  createSwitchResolver,
  type EntitlementPort,
  type SwitchResolver,
  type SwitchResolverDeps,
  type FlagContext,
  type TenantSwitchReader,
} from './switch-resolver';
export { readSetting } from './read-setting';
