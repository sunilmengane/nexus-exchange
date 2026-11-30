// story: P2-01 · The tenancy module (08 §4: tenancy.*): what other modules and routes may use.
export { resolveHost, type HostTenant } from './resolve-host';
export {
  createTenantFeatureReader,
  type TenantFeatureDb,
  type TenantFeatureReader,
} from './tenant-features';
