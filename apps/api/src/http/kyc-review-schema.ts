// story: T4-01 · 11 §3 (tenant and platform compliance: kyc) · rules 11, 12, 14 · The shapes the
// tenant's first line and the Client's MLRO share for the KYC review queue, and how one item is
// read for staff: provider labels and screening are shown (staff only), personal data masked.
import { maskDateOfBirth } from '@nexus/core';
import { z } from '@hono/zod-openapi';
import { sql, type Transaction } from '@nexus/db';
import { customerSummaries, kycProfile } from '../modules/customers';
import {
  INFO_TEMPLATES,
  REJECT_REASONS,
  REVIEW_DECISIONS,
  REVIEW_TIERS,
  reviewActions,
  applicantTasks,
  infoTemplatesFor,
  reviewChecks,
  reviewEvents,
  type ReviewItem,
  type Reviewer,
  type SlaHours,
} from '../modules/kyc';
import type { SettingsService } from '../modules/platform-settings';
import type { TenantKeys } from '../security';
import { problemSchema } from './problem';

export const reviewItemSchema = z
  .object({
    id: z.uuid(),
    tenantId: z.uuid(),
    customerId: z.uuid(),
    customerName: z.string(),
    status: z.string(),
    kind: z
      .enum(['ONBOARDING', 'TIER_UPGRADE'])
      .openapi({ description: 'C3-02: a request to raise a limit, at targetTier' }),
    targetTier: z.enum(['T2', 'T3']).nullable(),
    level: z.enum(['FIRST_LINE', 'MLRO']),
    pendingSince: z.iso.datetime(),
    slaDueAt: z.iso.datetime(),
    slaBreached: z.boolean(),
    providerResult: z.enum(['GREEN', 'RED', 'AMBER']).nullable(),
    providerLabels: z.array(z.string()),
    screening: z.enum(['CLEAR', 'POTENTIAL_MATCH']).nullable(),
    mlroReferral: z.string().nullable(),
    escalated: z.boolean(),
    nameUnavailable: z.boolean().openapi({
      description: 'The customer name could not be read (the tenant’s key); customerName is empty.',
    }),
    actions: z
      .array(z.enum(REVIEW_DECISIONS))
      .openapi({ description: 'What the caller may decide now (rule 14).' }),
    infoTemplates: z.array(z.enum(INFO_TEMPLATES)).openapi({
      description:
        'The information requests REQUEST_INFO may make on this item (an upgrade: uploads only).',
    }),
  })
  .openapi('KycReviewItem');

export const reviewDetailSchema = reviewItemSchema
  .extend({
    customer: z.object({
      name: z.string(),
      country: z.string(),
      dateOfBirthMasked: z.string().nullable(),
    }),
    checks: z.array(
      z.object({
        type: z.string(),
        result: z.enum(['GREEN', 'RED', 'AMBER']),
        documentId: z.uuid().nullable(),
        at: z.iso.datetime(),
      }),
    ),
    tasks: z
      .array(
        z.object({
          kind: z.enum(['UPLOAD', 'ID_CHECK']),
          docType: z.string().nullable(),
          status: z.enum(['OPEN', 'DONE', 'CANCELLED']),
          documentId: z.uuid().nullable(),
          at: z.iso.datetime(),
        }),
      )
      .openapi({ description: 'C3-04: what the customer was asked for, and what they sent' }),
    events: z.array(
      z.object({
        type: z.string(),
        level: z.enum(['FIRST_LINE', 'MLRO']),
        tier: z.string().nullable(),
        reasonCode: z.string().nullable(),
        templateKey: z.string().nullable(),
        rationale: z.string(),
        actorType: z.string(),
        at: z.iso.datetime(),
      }),
    ),
  })
  .openapi('KycReviewDetail');

export const decisionBodySchema = z
  .object({
    decision: z.enum(REVIEW_DECISIONS),
    tier: z
      .enum(REVIEW_TIERS)
      .optional()
      .openapi({ description: 'APPROVE: T3 is the MLRO’s only' }),
    reasonCode: z
      .enum(REJECT_REASONS)
      .optional()
      .openapi({ description: 'REJECT (internal only)' }),
    templateKey: z.enum(INFO_TEMPLATES).optional().openapi({ description: 'REQUEST_INFO' }),
    rationale: z.string().trim().min(10).max(1000),
  })
  .openapi('KycReviewDecision');

export const viewBodySchema = z.object({ reason: z.string().trim().min(5).max(500) });
export const documentViewSchema = z
  .object({
    url: z.string(),
    watermarkId: z.string(),
    mime: z.string(),
    expiresAt: z.iso.datetime(),
  })
  .openapi('DocumentView');

export const problem = (description: string) => ({
  description,
  content: { 'application/problem+json': { schema: problemSchema } },
});

export const idParam = z.object({ id: z.uuid() });
export const documentParam = z.object({ id: z.uuid(), documentId: z.uuid() });

/** comp.sla_first_line_hours and comp.sla_mlro_hours (the same clocks as held transfers). */
export async function slaHoursOf(settings: Pick<SettingsService, 'get'>): Promise<SlaHours> {
  const [firstLine, mlro] = await Promise.all([
    settings.get('comp.sla_first_line_hours'),
    settings.get('comp.sla_mlro_hours'),
  ]);
  return { firstLine, mlro };
}

/**
 * Rule 12: once an item is the MLRO's, the first line sees its status only, never why (no provider
 * labels, screening or referral).
 */
function shownTo(item: ReviewItem, reviewer: Reviewer): ReviewItem {
  if (reviewer.level === 'MLRO' || item.level === 'FIRST_LINE') return item;
  return { ...item, providerResult: null, providerLabels: [], screening: null, mlroReferral: null };
}

/**
 * The queue rows with the customers' names (one query per tenant). A tenant whose names cannot be
 * read (its key does not unwrap, or a query fails) does not blank the queue: its items come with an empty name and
 * `nameUnavailable`, and the failure is logged at error level (ids only, no personal data).
 */
export async function itemsView(
  trx: Transaction<unknown>,
  keysOf: (tenantId: string) => Promise<TenantKeys>,
  items: readonly ReviewItem[],
  reviewer: Reviewer,
) {
  const names = new Map<string, string>();
  const unavailable = new Set<string>();
  for (const tenantId of new Set(items.map((i) => i.tenantId))) {
    const ids = items.filter((i) => i.tenantId === tenantId).map((i) => i.customerId);
    // A savepoint per tenant: a SQL error in one lookup rolls back only that lookup, and the
    // transaction goes on (the route still writes its audit row).
    await sql`savepoint kyc_review_names`.execute(trx);
    try {
      const found = await customerSummaries(trx, await keysOf(tenantId), tenantId, ids);
      await sql`release savepoint kyc_review_names`.execute(trx);
      for (const [id, s] of found) names.set(id, s.name);
    } catch (err) {
      await sql`rollback to savepoint kyc_review_names`.execute(trx);
      await sql`release savepoint kyc_review_names`.execute(trx);
      unavailable.add(tenantId);
      console.error(
        JSON.stringify({
          level: 'error',
          msg: 'kyc review: customer names unavailable for a tenant',
          tenantId,
          items: ids.length,
          error: err instanceof Error ? err.name : 'unknown',
        }),
      );
    }
  }
  return items.map((i) => ({
    ...shownTo(i, reviewer),
    providerLabels: [...shownTo(i, reviewer).providerLabels],
    customerName: names.get(i.customerId) ?? '',
    nameUnavailable: unavailable.has(i.tenantId),
    actions: reviewActions(i, reviewer),
    infoTemplates: infoTemplatesFor(i.kind),
  }));
}

/** One item for staff: masked personal data (rule 11), checks, review events. */
export async function detailView(
  trx: Transaction<unknown>,
  keys: TenantKeys,
  item: ReviewItem,
  reviewer: Reviewer,
) {
  const summary = (await customerSummaries(trx, keys, item.tenantId, [item.customerId])).get(
    item.customerId,
  );
  const profile = await kycProfile(trx, keys, item.customerId);
  return {
    ...shownTo(item, reviewer),
    providerLabels: [...shownTo(item, reviewer).providerLabels],
    customerName: summary?.name ?? '',
    nameUnavailable: false,
    actions: reviewActions(item, reviewer),
    infoTemplates: infoTemplatesFor(item.kind),
    customer: {
      name: summary?.name ?? '',
      country: summary?.country ?? 'ZZ',
      dateOfBirthMasked: profile.personal ? maskDateOfBirth(profile.personal.dob) : null,
    },
    checks: (await reviewChecks(trx, item.id)) as {
      type: string;
      result: 'GREEN' | 'RED' | 'AMBER';
      documentId: string | null;
      at: string;
    }[],
    tasks: (await applicantTasks(trx, item.id)).map((t) => ({
      kind: t.kind,
      docType: t.docType,
      status: t.status,
      documentId: t.documentId,
      at: t.completedAt ?? t.createdAt,
    })),
    // Rule 12: the first line never reads the MLRO's events.
    events: await reviewEvents(trx, item.id, reviewer),
  };
}
