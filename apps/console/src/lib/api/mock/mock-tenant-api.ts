// story: T1-01, T1-02, T2-01, T2-02, T3-01, T3-02 · Mock TenantApi on SAMPLE data. It plays the server: raw states
// leave only as staff views (rule 12, OQ-61), emails leave masked (rule 11), money as strings (11 §1),
// and everything is parsed back through the wire schemas so screens cross the real boundary.
import {
  averageMoney,
  percentChange,
  pointsChange,
  staffComplianceStatus,
  staffCustomerView,
  staffTransferEvent,
  staffTransferView,
  toDecimalString,
  type Money,
  type TransferStatus,
} from '@nexus/core';
import type { CustomerFilter, TenantApi } from '../tenant-api-contract';
import {
  attentionItemSchema,
  dashboardSchema,
  pageSchema,
  staffProfileSchema,
  tenantCustomerDetailSchema,
  tenantCustomerSchema,
  tenantSchema,
  tenantTransferDetailSchema,
  tenantTransferSchema,
  type AttentionItem,
  type Page,
  type Period,
} from '../schemas';
import * as fx from './fixtures';

const MAX_LIMIT = 200; // 11 §1

const wire = (m: Money) => ({ amountMinor: m.minor.toString(), currency: m.currency });
const gbp = (minor: string): Money => ({ minor: BigInt(minor), currency: 'GBP' });

/** Rule 11: "tunde.a@mail.co.uk" -> "t•••@mail.co.uk". */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  return `${local.slice(0, 1)}•••@${domain}`;
}

function refFor(createdAt: Date, suffix: string): string {
  const y = String(createdAt.getUTCFullYear()).slice(2);
  const m = String(createdAt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(createdAt.getUTCDate()).padStart(2, '0');
  return `NX-${y}${m}${d}-${suffix}`;
}

/** Deterministic daily volumes for the chart (sample): £30k–£60k a day. */
function sampleDailyVolume(end: Date, days: number) {
  let seed = 7;
  return Array.from({ length: days }, (_, i) => {
    seed = (seed * 48271) % 2147483647;
    const minor = 3_000_000n + BigInt(seed % 3_000_000);
    const date = new Date(end.getTime() - (days - 1 - i) * 86_400_000);
    return { date: date.toISOString().slice(0, 10), volume: wire({ minor, currency: 'GBP' }) };
  });
}

function paginate<T extends { id: string }>(
  items: readonly T[],
  limit: number,
  cursor: string | null,
) {
  const size = Math.min(Math.max(1, limit), MAX_LIMIT);
  const start = cursor ? items.findIndex((i) => i.id === cursor) + 1 : 0;
  if (cursor && start === 0) throw new Error('invalid cursor');
  const slice = items.slice(start, start + size);
  const last = slice.at(-1);
  return { slice, nextCursor: last && start + size < items.length ? last.id : null };
}

/** 02 §4.2: roles holding `tenant.compliance.read`, who may see a case reference (never a reason). */
const COMPLIANCE_READERS = new Set<string>(['ADMIN', 'COMPLIANCE']);

const HAPPY_PATH: readonly TransferStatus[] = [
  'AWAITING_PAYMENT',
  'FUNDS_RECEIVED',
  'SCREENING',
  'READY_FOR_FX',
  'FX_BOOKED',
  'PAYOUT_SUBMITTED',
  'COMPLETED',
];
const TERMINAL = new Set<TransferStatus>([
  'COMPLETED',
  'REFUNDED',
  'CANCELLED',
  'EXPIRED',
  'REJECTED',
]);
const FAILED = new Set<TransferStatus>(['PAYOUT_FAILED', 'RETURNED']);

/** The status history a sample transfer went through to reach its current status (07 §1). */
function sampleHistory(status: TransferStatus): TransferStatus[] {
  const upTo = (s: TransferStatus) => HAPPY_PATH.slice(0, HAPPY_PATH.indexOf(s) + 1);
  if (HAPPY_PATH.includes(status)) return upTo(status);
  switch (status) {
    case 'ON_HOLD':
    case 'FROZEN':
      return [...upTo('SCREENING'), status];
    case 'PAYOUT_FAILED':
      return [...upTo('PAYOUT_SUBMITTED'), 'PAYOUT_FAILED'];
    case 'REFUND_PENDING':
      return [...upTo('PAYOUT_SUBMITTED'), 'PAYOUT_FAILED', 'REFUND_PENDING'];
    case 'REFUNDED':
      return [...upTo('PAYOUT_SUBMITTED'), 'PAYOUT_FAILED', 'REFUND_PENDING', 'REFUNDED'];
    case 'CANCELLED':
    case 'EXPIRED':
      return ['AWAITING_PAYMENT', status];
    default:
      throw new Error(`no sample history for ${status}`);
  }
}

/** Transfers that count against a customer's limits: everything not refunded or closed. */
const NOT_COUNTED = new Set<TransferStatus>(['REFUNDED', 'CANCELLED', 'EXPIRED', 'REJECTED']);

/** Sample device ids: stable per customer and position. */
const deviceId = (customerId: string, i: number) =>
  `e${customerId.slice(1, -2)}${String(i).padStart(2, '0')}`;

export function createMockTenantApi(options: { now?: () => Date } = {}): TenantApi {
  const now = options.now ?? (() => new Date());
  const customerOf = (id: string) => {
    const customer = fx.customers.find((c) => c.id === id);
    if (!customer) throw new Error(`fixture customer ${id} missing`);
    return customer;
  };

  function serialiseTransfer(f: fx.TransferFixture) {
    const createdAt = new Date(now().getTime() - f.minutesAgo * 60_000);
    const customer = customerOf(f.customerId);
    return {
      id: f.id,
      ref: refFor(createdAt, f.refSuffix),
      customer: { id: customer.id, name: customer.name, country: 'GB' },
      recipient: { name: f.recipient.name, country: 'NG', bankName: f.recipient.bankName },
      send: wire(gbp(f.sendMinor)),
      receive: wire({ minor: BigInt(f.receiveMinor), currency: 'NGN' }),
      payInMethod: f.payInMethod,
      staffStatus: staffTransferView(f.status),
      createdAt: createdAt.toISOString(),
    };
  }

  function serialiseTransferDetail(f: fx.TransferFixture, d: fx.TransferDetailFixture) {
    const base = serialiseTransfer(f);
    const created = new Date(base.createdAt).getTime();
    const history = sampleHistory(f.status);
    // One step a minute from creation, never later than now.
    const at = (i: number) =>
      new Date(Math.min(created + i * 60_000, now().getTime())).toISOString();
    const timeline = history.map((status, i) => ({
      event: staffTransferEvent(status),
      state: FAILED.has(status)
        ? 'FAILED'
        : i === history.length - 1 && !TERMINAL.has(status)
          ? 'CURRENT'
          : 'DONE',
      at: at(i),
      actor:
        status === 'AWAITING_PAYMENT'
          ? { type: 'CUSTOMER', name: base.customer.name }
          : status === 'REFUND_PENDING'
            ? { type: 'STAFF', name: fx.staff.name }
            : status === 'COMPLETED' || FAILED.has(status)
              ? { type: 'PARTNER', name: fx.samplePayoutPartner }
              : { type: 'SYSTEM', name: null },
    }));
    const submitted = history.indexOf('PAYOUT_SUBMITTED');
    const rejected = history.includes('PAYOUT_FAILED');
    const send = gbp(f.sendMinor);
    const fee = gbp(d.feeMinor);
    const staffRole: string = fx.staff.role;
    return {
      ...base,
      recipient: {
        ...base.recipient,
        accountMasked: `••••${d.accountLast4}`,
        nameCheck: 'MATCHED',
      },
      quote: {
        fee: wire(fee),
        total: wire({ minor: send.minor + fee.minor, currency: 'GBP' }),
        customerRate: fx.sampleCustomerRate,
        tenantMarginBps: fx.sampleTenantMarginBps,
        tenantRevenue: wire(gbp(d.tenantRevenueMinor)),
        // clientRevenue is left out: `tenant.showClientMargin` is off by default (14 §).
      },
      payment: { instrument: d.instrument },
      timeline,
      payoutAttempts:
        submitted < 0
          ? []
          : [
              {
                attempt: 1,
                partner: fx.samplePayoutPartner,
                partnerRef: `PSK-${f.refSuffix}`,
                result: rejected ? 'REJECTED' : f.status === 'COMPLETED' ? 'ACCEPTED' : 'SUBMITTED',
                partnerMessage: rejected ? (d.partnerMessage ?? null) : null,
                at: at(submitted),
              },
            ],
      compliance: {
        status: staffComplianceStatus(f.status),
        caseRef: COMPLIANCE_READERS.has(staffRole) ? (d.caseRef ?? null) : null,
      },
    };
  }

  function serialiseCustomer(c: fx.CustomerFixture) {
    return {
      id: c.id,
      ref: c.ref,
      name: c.name,
      emailMasked: maskEmail(c.email),
      type: c.type,
      tier: c.tier,
      staffStatus: staffCustomerView(c.status),
      riskBand: c.riskBand,
      sentLifetime: wire(gbp(c.sentLifetimeMinor)),
      joinedAt: new Date(now().getTime() - c.joinedDaysAgo * 86_400_000).toISOString(),
    };
  }

  function serialiseCustomerDetail(c: fx.CustomerFixture, d: fx.CustomerDetailFixture) {
    const ago = (minutes: number) => new Date(now().getTime() - minutes * 60_000).toISOString();
    const own = fx.transfers
      .map((f, i) => ({ f, d: fx.transferDetails[i] }))
      .filter(({ f }) => f.customerId === c.id);
    const counted = own.filter(({ f }) => !NOT_COUNTED.has(f.status));
    const sum = (items: typeof own) =>
      items.reduce((total, { f }) => total + BigInt(f.sendMinor), 0n);
    // Sample: every sample transfer is within 30 days and every customer joined within 365 days,
    // so the 30-day window is the counted transfers and the 365-day window adds the delivered
    // lifetime total to what is still in flight.
    const inFlight = counted.filter(({ f }) => f.status !== 'COMPLETED');
    const used30 = sum(counted);
    const used365 = BigInt(c.sentLifetimeMinor) + sum(inFlight);
    const limits = c.tier ? fx.tierLimits[c.tier] : undefined;
    const lifetime = gbp(c.sentLifetimeMinor);

    const byRecipient = new Map<string, typeof own>();
    for (const item of own) {
      byRecipient.set(item.f.recipient.name, [
        ...(byRecipient.get(item.f.recipient.name) ?? []),
        item,
      ]);
    }

    return {
      ...serialiseCustomer(c),
      stats: {
        transferCount: d.transferCount,
        averageTransfer: d.transferCount > 0 ? wire(averageMoney(lifetime, d.transferCount)) : null,
        lastActiveAt: d.lastActiveMinutesAgo === null ? null : ago(d.lastActiveMinutesAgo),
        openTickets: d.openTickets,
      },
      personal:
        c.type === 'BUSINESS'
          ? null
          : {
              phoneMasked: `${d.phone.countryCode} •••• ••${d.phone.last4}`,
              dateOfBirthMasked: d.birthYear === null ? null : `••/••/${d.birthYear}`,
              addressMasked: d.street === null ? null : `•• ${d.street}`,
              nationalities: d.nationalities,
              occupation: d.occupation,
            },
      limits: {
        reviewedAt: d.tierReviewedDaysAgo === null ? null : ago(d.tierReviewedDaysAgo * 1_440),
        windows: limits
          ? [
              {
                window: 'ROLLING_30_DAYS',
                used: wire(gbp(used30.toString())),
                limit: wire(gbp(limits.days30)),
              },
              {
                window: 'ROLLING_365_DAYS',
                used: wire(gbp(used365.toString())),
                limit: limits.days365 === null ? null : wire(gbp(limits.days365)),
              },
            ]
          : [],
      },
      devices: d.devices.map((device, i) => ({
        id: deviceId(c.id, i),
        kind: device.kind,
        name: device.name,
        appVersion: device.appVersion,
        trusted: device.trusted,
        lastSeenAt: ago(device.lastSeenMinutesAgo),
        city: device.city,
      })),
      recipients: [...byRecipient.values()].map((items) => {
        const first = items[0];
        if (!first?.d) throw new Error('fixture transfer detail missing');
        const failed = items.filter(({ f }) => f.status === 'PAYOUT_FAILED');
        return {
          name: first.f.recipient.name,
          country: 'NG',
          bankName: first.f.recipient.bankName,
          accountMasked: `••${first.d.accountLast4}`,
          nameCheck: 'MATCHED',
          transferCount: items.length,
          lastPayoutFailedAt:
            failed.length === 0 ? null : ago(Math.min(...failed.map(({ f }) => f.minutesAgo))),
        };
      }),
    };
  }

  return {
    async getTenant() {
      return tenantSchema.parse(fx.tenant);
    },

    async getStaffProfile() {
      return staffProfileSchema.parse(fx.staff);
    },

    async getDashboard(period: Period) {
      const d = fx.dashboard[period];
      return dashboardSchema.parse({
        period,
        volume: wire(gbp(d.volume[0])),
        volumeChange: percentChange(BigInt(d.volume[0]), BigInt(d.volume[1])),
        transfers: d.transfers[0],
        transfersChange: percentChange(BigInt(d.transfers[0]), BigInt(d.transfers[1])),
        revenue: wire(gbp(d.revenue[0])),
        revenueChange: percentChange(BigInt(d.revenue[0]), BigInt(d.revenue[1])),
        newCustomers: d.newCustomers[0],
        newCustomersChange: percentChange(BigInt(d.newCustomers[0]), BigInt(d.newCustomers[1])),
        successRateBps: d.successBps[0],
        successRateChange: pointsChange(d.successBps[0], d.successBps[1]),
        dailyVolume: sampleDailyVolume(now(), 30),
      });
    },

    async getAttention() {
      // Derived from the same sample data the lists show, so the numbers always agree.
      const views = fx.transfers.map((f) => ({ f, v: staffTransferView(f.status) }));
      const held = views.filter(({ v }) => v.group === 'ON_HOLD');
      const items: AttentionItem[] = [];
      if (held.length > 0) {
        items.push({
          kind: 'TRANSFERS_ON_HOLD',
          count: held.length,
          minutes: Math.max(...held.map(({ f }) => f.minutesAgo)),
        });
      }
      const kyc = fx.customers.filter(
        (c) => staffCustomerView(c.status).group === 'NEEDS_REVIEW',
      ).length;
      if (kyc > 0) items.push({ kind: 'KYC_TO_REVIEW', count: kyc });
      const failed = fx.transfers.filter((f) => f.status === 'PAYOUT_FAILED').length;
      if (failed > 0) items.push({ kind: 'FAILED_PAYOUTS', count: failed });
      items.push({ kind: 'TICKETS_NEAR_DEADLINE', ...fx.supportAttention.ticketsNearDeadline });
      items.push({ kind: 'COMPLAINTS_DUE', ...fx.supportAttention.complaintsDue });
      return items.map((i) => attentionItemSchema.parse(i));
    },

    async listTransfers({
      limit = 50,
      cursor = null,
      filter = 'ALL',
      q = '',
      customerId,
    }: Parameters<TenantApi['listTransfers']>[0] = {}): Promise<
      Page<ReturnType<typeof tenantTransferSchema.parse>>
    > {
      const query = q.trim().toLowerCase();
      const rows = [...fx.transfers]
        .sort((a, b) => a.minutesAgo - b.minutesAgo)
        .filter((f) => customerId === undefined || f.customerId === customerId)
        .map(serialiseTransfer)
        .filter((r) => filter === 'ALL' || r.staffStatus.group === filter)
        .filter(
          (r) =>
            query === '' ||
            r.ref.toLowerCase().includes(query) ||
            r.customer.name.toLowerCase().includes(query) ||
            r.recipient.name.toLowerCase().includes(query) ||
            toDecimalString(gbp(r.send.amountMinor)).startsWith(
              query.replace(/^£/, '').replaceAll(',', ''),
            ),
        );
      const { slice, nextCursor } = paginate(rows, limit, cursor);
      return pageSchema(tenantTransferSchema).parse({ data: slice, nextCursor });
    },

    async getTransfer(id: string) {
      const i = fx.transfers.findIndex((f) => f.id === id);
      const f = fx.transfers[i];
      const d = fx.transferDetails[i];
      if (!f || !d) return null;
      return tenantTransferDetailSchema.parse(serialiseTransferDetail(f, d));
    },

    async getCustomer(id: string) {
      const c = fx.customers.find((x) => x.id === id);
      const d = fx.customerDetails[id];
      if (!c || !d) return null;
      return tenantCustomerDetailSchema.parse(serialiseCustomerDetail(c, d));
    },

    async listCustomers({ limit = 50, cursor = null, filter = 'ALL', q = '' } = {}) {
      const query = q.trim().toLowerCase();
      const rows = [...fx.customers]
        .sort((a, b) => a.joinedDaysAgo - b.joinedDaysAgo || a.name.localeCompare(b.name))
        .filter((c) => {
          const f: CustomerFilter = filter;
          if (f === 'ALL') return true;
          if (f === 'INDIVIDUAL' || f === 'BUSINESS') return c.type === f;
          return staffCustomerView(c.status).group === f;
        })
        // Search by name, reference or exact email (11 §1 `q`). Matching an email never returns it
        // unmasked: results carry emailMasked only (rule 11).
        .filter(
          (c) =>
            query === '' ||
            c.name.toLowerCase().includes(query) ||
            c.ref.toLowerCase().includes(query) ||
            c.email.toLowerCase() === query,
        )
        .map(serialiseCustomer);
      const { slice, nextCursor } = paginate(rows, limit, cursor);
      return pageSchema(tenantCustomerSchema).parse({ data: slice, nextCursor });
    },
  };
}
