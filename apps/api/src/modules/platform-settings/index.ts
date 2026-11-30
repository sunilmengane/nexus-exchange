// story: P21-01 · The platform-settings module (08 §4: platform.setting*): what other modules may use.
// Changing settings (S14, approvals) arrives with S14-08 / P21-03.
export {
  SettingMissingError,
  createSettingsService,
  type SettingsService,
  type SettingsServiceOptions,
} from './settings-service';
