// story: P19-05 · Mock implementation of CustomerApi on SAMPLE data. It plays the server's part:
// raw states stay here and leave only as customerStatus (rule 12), amounts are serialised as strings
// (11 §1) and parsed back through the wire schemas, so screens exercise the real boundary.
import { convertFloor, customerStatusView, type Money } from '@nexus/core';
import type { CustomerApi, TransferFilter } from '../customer-api-contract';
import {
  customerTransferSchema,
  limitsSchema,
  pageSchema,
  profileSchema,
  quoteSchema,
  recipientSchema,
  walletSchema,
  type CustomerTransfer,
  type Page,
} from '../schemas';
import * as fx from './fixtures';

const LOCK_MINUTES = 15; // `limits.lock` default (25); the real value comes from platform settings
const MAX_LIMIT = 200; // 11 §1 pagination maximum

const wire = (m: Money) => ({ amountMinor: m.minor.toString(), currency: m.currency });

function refFor(createdAt: Date, suffix: string): string {
  const y = String(createdAt.getUTCFullYear()).slice(2);
  const m = String(createdAt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(createdAt.getUTCDate()).padStart(2, '0');
  return `NX-${y}${m}${d}-${suffix}`;
}

function matchesFilter(
  filter: TransferFilter,
  view: { needsCustomer: boolean; terminal: boolean },
) {
  switch (filter) {
    case 'ALL':
      return true;
    case 'NEEDS_YOU':
      return view.needsCustomer;
    case 'DONE':
      return view.terminal;
    case 'IN_PROGRESS':
      return !view.terminal && !view.needsCustomer;
  }
}

export function createMockCustomerApi(options: { now?: () => Date } = {}): CustomerApi {
  const now = options.now ?? (() => new Date());

  function serialiseTransfer(t: fx.TransferFixture) {
    const recipient = fx.recipients.find((r) => r.id === t.recipientId);
    if (!recipient) throw new Error(`fixture transfer ${t.id} has no recipient`);
    const createdAt = new Date(now().getTime() - t.minutesAgo * 60_000);
    return {
      id: t.id,
      ref: refFor(createdAt, t.refSuffix),
      customerStatus: customerStatusView(t.status),
      recipient: {
        name: recipient.name,
        country: recipient.country,
        bankName: recipient.bankName,
        accountLast4: recipient.accountLast4,
      },
      send: { amountMinor: t.sendMinor, currency: 'GBP' },
      receive: { amountMinor: t.receiveMinor, currency: 'NGN' },
      createdAt: createdAt.toISOString(),
      actions: fx.CUSTOMER_ACTIONS[t.status] ?? [],
    };
  }

  return {
    async getProfile() {
      return profileSchema.parse(fx.profile);
    },

    async getLimits() {
      return limitsSchema.parse(fx.limits);
    },

    async listWallets() {
      return fx.wallets.map((w) => walletSchema.parse(w));
    },

    async listRecipients() {
      return fx.recipients.map((r) => recipientSchema.parse(r));
    },

    async listTransfers({ limit = 50, cursor = null, filter = 'ALL' } = {}): Promise<
      Page<CustomerTransfer>
    > {
      const size = Math.min(Math.max(1, limit), MAX_LIMIT);
      const ordered = [...fx.transfers]
        .sort((a, b) => a.minutesAgo - b.minutesAgo)
        .filter((t) => matchesFilter(filter, customerStatusView(t.status)));
      const start = cursor ? ordered.findIndex((t) => t.id === cursor) + 1 : 0;
      if (cursor && start === 0) throw new Error('invalid cursor');
      const slice = ordered.slice(start, start + size);
      const last = slice.at(-1);
      const nextCursor = last && start + size < ordered.length ? last.id : null;
      return pageSchema(customerTransferSchema).parse({
        data: slice.map(serialiseTransfer),
        nextCursor,
      });
    },

    async createIndicativeQuote({ send, to }) {
      if (send.currency !== 'GBP' || to !== 'NGN')
        throw new Error('mock corridor is GBP → NGN only');
      if (send.minor <= 0n) throw new Error('send amount must be positive');
      const fee: Money = { minor: BigInt(fx.SAMPLE_FEE_GBP_MINOR), currency: 'GBP' };
      const receive = convertFloor(send, fx.SAMPLE_RATE_GBP_NGN, 'NGN'); // BR-MN-03 floor
      const issued = now();
      return quoteSchema.parse({
        id: crypto.randomUUID(),
        type: 'INDICATIVE',
        corridorCode: 'GB-NG-BANK',
        send: wire(send),
        receive: wire(receive),
        fee: wire(fee),
        total: wire({ minor: send.minor + fee.minor, currency: 'GBP' }),
        customerRate: fx.SAMPLE_RATE_GBP_NGN,
        rateDisplay: fx.SAMPLE_RATE_GBP_NGN,
        deliveryEstimate: {
          text: 'Arrives in minutes',
          latestAt: new Date(issued.getTime() + 30 * 60_000).toISOString(),
        },
        expiresAt: new Date(issued.getTime() + LOCK_MINUTES * 60_000).toISOString(),
      });
    },
  };
}
