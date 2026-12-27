// story: P2-01 · The tenancy module (08 §4: tenancy.*): what other modules and routes may use.
export { resolveHost, type HostTenant } from './resolve-host';
export { tenantBrandName } from './brand';
export {
  TENANT_FEATURE_CACHE_TTL_MS,
  createTenantFeatureReader,
  type TenantFeatureDb,
  type TenantFeatureReader,
} from './tenant-features';
export { tenantCorridor, type TenantCorridor } from './tenant-corridor';
export { complianceModeOf, tenantComplianceMode, type ComplianceMode } from './compliance-mode';
export { listVerifiedDomains } from './domains';
export { enabledCorridorIds } from './sending-corridors';
