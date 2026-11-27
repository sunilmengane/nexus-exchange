// story: P22-02 · 09 §0.2 · CLAUDE.md rule 4 · Who a database transaction runs for.
// Validated before anything reaches Postgres: a malformed id must fail loudly here, not become an
// empty setting that silently matches no rows (or, worse, a typo that matches the wrong ones).

/** 09 §1 identity.user_account.actor_type, plus SYSTEM for jobs and webhooks. */
export const ACTOR_TYPES = ['CUSTOMER', 'TENANT_STAFF', 'PLATFORM_STAFF', 'SYSTEM'] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

/** The context of one request or job inside one tenant (rule 4: from the verified token, never the URL). */
export interface TenantContext {
  readonly tenantId: string;
  readonly actorType: ActorType;
  /** Null only for SYSTEM (jobs, webhooks). */
  readonly actorId: string | null;
  /** Required for CUSTOMER actors (restrictive customer policies, 09 §0.3); null otherwise. */
  readonly customerId?: string | null;
}

/** The context of platform work across tenants (platform modules only). */
export interface PlatformContext {
  readonly actorType: Extract<ActorType, 'PLATFORM_STAFF' | 'SYSTEM'>;
  readonly actorId: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class InvalidDbContextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidDbContextError';
  }
}

function uuid(value: string | null | undefined, field: string): string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new InvalidDbContextError(`${field} must be a UUID`);
  }
  return value.toLowerCase();
}

function actor(actorType: string, actorId: string | null): string | null {
  if (!(ACTOR_TYPES as readonly string[]).includes(actorType)) {
    throw new InvalidDbContextError(`unknown actorType`);
  }
  if (actorType === 'SYSTEM') return actorId === null ? null : uuid(actorId, 'actorId');
  return uuid(actorId, 'actorId');
}

/** The settings withTenant() writes, as Postgres sees them ('' reads as NULL in app.*() helpers). */
export interface ContextSettings {
  readonly tenantId: string;
  readonly actorId: string;
  readonly actorType: string;
  readonly customerId: string;
}

export function tenantSettings(ctx: TenantContext): ContextSettings {
  const tenantId = uuid(ctx.tenantId, 'tenantId');
  const actorId = actor(ctx.actorType, ctx.actorId);
  let customerId = '';
  if (ctx.actorType === 'CUSTOMER') {
    customerId = uuid(ctx.customerId, 'customerId');
  } else if (ctx.customerId !== undefined && ctx.customerId !== null) {
    throw new InvalidDbContextError('customerId is only for CUSTOMER actors');
  }
  return { tenantId, actorId: actorId ?? '', actorType: ctx.actorType, customerId };
}

export function platformSettings(ctx: PlatformContext): ContextSettings {
  if (ctx.actorType !== 'PLATFORM_STAFF' && ctx.actorType !== 'SYSTEM') {
    throw new InvalidDbContextError('platform work runs as PLATFORM_STAFF or SYSTEM');
  }
  const actorId = actor(ctx.actorType, ctx.actorId);
  return { tenantId: '', actorId: actorId ?? '', actorType: ctx.actorType, customerId: '' };
}
