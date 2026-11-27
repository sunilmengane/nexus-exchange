// story: P19-03 · 08 §5.4 · 09 jobs.idempotency_record · BR-TR-04 · rules 4, 5
// Postgres store for inbound Idempotency-Key records, always inside withTenant() as app_user, so
// RLS keeps every tenant's keys apart. Time comes from the database clock (now()), never the
// function's, so expiry and locks agree across instances.
import { sql, withTenant, type Generated, type Kysely, type TenantContext } from '@nexus/db';

/** Kysely shape of jobs.idempotency_record (until `pnpm db:types` generates it). */
export interface IdempotencyDb {
  'jobs.idempotency_record': {
    tenant_id: string;
    key: string;
    actor_id: string | null;
    route: string;
    request_hash: string;
    status: Generated<'IN_PROGRESS' | 'COMPLETED'>;
    locked_until: Date | null;
    response_status: number | null;
    response_body: unknown;
    created_at: Generated<Date>;
    expires_at: Generated<Date>;
  };
}

export interface IdempotentRequest {
  readonly key: string;
  /** Route template, e.g. "POST /v1/customer/transfers". */
  readonly route: string;
  /** SHA-256 hex of method, route and canonical body. */
  readonly requestHash: string;
}

export type ClaimResult =
  | { readonly kind: 'claimed' }
  | { readonly kind: 'replay'; readonly status: number; readonly body: unknown }
  | { readonly kind: 'mismatch' }
  | { readonly kind: 'in_progress' };

export interface IdempotencyStore {
  /** Claims the key for this request, or says why not (replay, mismatch, still in progress). */
  claim(ctx: TenantContext, request: IdempotentRequest): Promise<ClaimResult>;
  /** Stores the final response (2xx, or a 4xx that would be the same on retry). */
  complete(ctx: TenantContext, key: string, status: number, body: unknown): Promise<void>;
  /** Frees the key so the client can retry (5xx, or a 4xx that depends on time or credentials). */
  release(ctx: TenantContext, key: string): Promise<void>;
}

/**
 * How long a claim blocks retries before another request may take it over: longer than the
 * longest a function can run (rule 6: 240 s), so a live owner is never overtaken.
 */
export const IDEMPOTENCY_LOCK_SECONDS = 300;

const TABLE = 'jobs.idempotency_record' as const;

export function createIdempotencyStore(
  db: Kysely<IdempotencyDb>,
  lockSeconds = IDEMPOTENCY_LOCK_SECONDS,
): IdempotencyStore {
  const lockUntil = sql<Date>`now() + make_interval(secs => ${lockSeconds})`;

  return {
    claim(ctx, { key, route, requestHash }) {
      return withTenant(db, ctx, async (trx) => {
        // A concurrent request with the same key waits here until the first one commits.
        const inserted = await trx
          .insertInto(TABLE)
          .values({
            tenant_id: ctx.tenantId,
            key,
            actor_id: ctx.actorId,
            route,
            request_hash: requestHash,
            locked_until: lockUntil,
          })
          .onConflict((oc) => oc.columns(['tenant_id', 'key']).doNothing())
          .returning('key')
          .executeTakeFirst();
        if (inserted) return { kind: 'claimed' };

        const row = await trx
          .selectFrom(TABLE)
          .select([
            'actor_id',
            'route',
            'request_hash',
            'status',
            'response_status',
            'response_body',
            sql<boolean>`expires_at <= now()`.as('expired'),
            sql<boolean>`coalesce(locked_until > now(), false)`.as('locked'),
          ])
          .where('key', '=', key)
          .forUpdate()
          .executeTakeFirstOrThrow();

        if (row.expired) {
          // Older than 24 h: the key starts over as a new request (BR-TR-04).
          await trx
            .updateTable(TABLE)
            .set({
              actor_id: ctx.actorId,
              route,
              request_hash: requestHash,
              status: 'IN_PROGRESS',
              locked_until: lockUntil,
              response_status: null,
              response_body: null,
              created_at: sql<Date>`now()`,
              expires_at: sql<Date>`now() + interval '24 hours'`,
            })
            .where('key', '=', key)
            .execute();
          return { kind: 'claimed' };
        }
        if (
          row.actor_id !== (ctx.actorId?.toLowerCase() ?? null) ||
          row.route !== route ||
          row.request_hash !== requestHash
        ) {
          return { kind: 'mismatch' };
        }
        if (row.status === 'COMPLETED' && row.response_status !== null) {
          return { kind: 'replay', status: row.response_status, body: row.response_body };
        }
        if (row.locked) return { kind: 'in_progress' };
        // The owner died without finishing (its lock ran out): this request takes the key over.
        await trx
          .updateTable(TABLE)
          .set({ locked_until: lockUntil })
          .where('key', '=', key)
          .execute();
        return { kind: 'claimed' };
      });
    },

    async complete(ctx, key, status, body) {
      await withTenant(db, ctx, (trx) =>
        trx
          .updateTable(TABLE)
          .set({
            status: 'COMPLETED',
            response_status: status,
            response_body: body === undefined ? null : JSON.stringify(body),
            locked_until: null,
          })
          .where('key', '=', key)
          .where('status', '=', 'IN_PROGRESS')
          .execute(),
      );
    },

    async release(ctx, key) {
      await withTenant(db, ctx, (trx) =>
        trx.deleteFrom(TABLE).where('key', '=', key).where('status', '=', 'IN_PROGRESS').execute(),
      );
    },
  };
}
