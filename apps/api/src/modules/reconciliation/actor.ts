// story: P13-01 · rule 11 · Who reconciles: platform staff (or SYSTEM for a scheduled import), with
// the request they came in on, for the audit events.
import type { PlatformContext } from '@nexus/db/platform';
import type { AuditRequestMeta } from '../audit';

export interface ReconActor {
  readonly ctx: PlatformContext;
  readonly meta: AuditRequestMeta;
}
