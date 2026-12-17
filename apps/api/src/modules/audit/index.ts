// story: P16-01 · The audit module (08 §4: audit.*): what other modules may use.
export {
  InvalidAuditEventError,
  recordAudit,
  recordPlatformAudit,
  type AuditDb,
  type AuditEvent,
  type AuditRequestMeta,
} from './audit-service';
export { RecentReads } from './recent-reads';
