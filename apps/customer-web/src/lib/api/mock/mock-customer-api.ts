// story: P19-05, C7-07 · Mock implementation of CustomerApi on SAMPLE data. It plays the server's
// part: raw states stay here and leave only as customerStatus (rule 12), amounts are serialised as
// strings (11 §1) and parsed back through the wire schemas, quotes are immutable snapshots and
// money-moving POSTs honour Idempotency-Key (rule 5). State lives in memory per instance.
import {
  convertFloor,
  customerActionsFor,
  customerRecipientView,
  customerStatusView,
  toDecimalString,
  type Money,
  type TransferStatus,
} from '@nexus/core';
import { ApiError, type CustomerApi, type TransferFilter } from '../customer-api-contract';
import {
  corridorSchema,
  createdTransferSchema,
  customerTransferSchema,
  limitsSchema,
  pageSchema,
  profileSchema,
  quoteSchema,
  receiptSchema,
  recipientSchema,
  tenantConfigSchema,
  transferDetailSchema,
  walletSchema,
  type CreatedTransfer,
  type CreateTransferRequest,
  type CustomerTransfer,
  type Page,
  type Quote,
} from '../schemas';
import { moneyToWire, quoteToWire } from '../wire';
import * as fx from './fixtures';

const LOCK_MINUTES = 15; // `limits.lock` default (25); the real value comes from platform settings
const MAX_LIMIT = 200; // 11 §1 pagination maximum

interface TransferRecord {
  id: string;
  refSuffix: string;
  status: TransferStatus;
  recipientId: string;
  send: Money;
  receive: Money;
  createdAt: Date;
  lockedQuote?: Quote;
}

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

/** C11-01 search: recipient name, reference, or the amount sent ("300" matches £300.00). */
function matchesQuery(r: TransferRecord, query: string): boolean {
  const recipient = fx.recipients.find((x) => x.id === r.recipientId);
  return (
    (recipient?.name.toLowerCase().includes(query) ?? false) ||
    refFor(r.createdAt, r.refSuffix).toLowerCase().includes(query) ||
    toDecimalString(r.send).startsWith(query.replaceAll(',', '').replace(/^£/, ''))
  );
}

/** Stable JSON of a request body, for comparing idempotent retries. */
function canonical(value: CreateTransferRequest): string {
  return JSON.stringify(
    Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))),
  );
}

export function createMockCustomerApi(options: { now?: () => Date } = {}): CustomerApi {
  const now = options.now ?? (() => new Date());
  const startedAt = now();
  const issuedQuotes = new Map<string, Quote>();
  const idempotency = new Map<string, { body: string; result: CreatedTransfer }>();
  const records: TransferRecord[] = fx.transfers.map((t) => ({
    id: t.id,
    refSuffix: t.refSuffix,
    status: t.status,
    recipientId: t.recipientId,
    send: { minor: BigInt(t.sendMinor), currency: 'GBP' },
    receive: { minor: BigInt(t.receiveMinor), currency: 'NGN' },
    createdAt: new Date(startedAt.getTime() - t.minutesAgo * 60_000),
  }));

  function recipientOf(id: string) {
    const recipient = fx.recipients.find((r) => r.id === id);
    if (!recipient) throw new ApiError('NOT_FOUND', 404, 'Recipient not found');
    return recipient;
  }

  function serialise(r: TransferRecord) {
    const recipient = recipientOf(r.recipientId);
    return {
      id: r.id,
      ref: refFor(r.createdAt, r.refSuffix),
      customerStatus: customerStatusView(r.status),
      recipient: {
        name: recipient.name,
        country: recipient.country,
        bankName: recipient.bankName,
        accountLast4: recipient.accountLast4,
      },
      send: moneyToWire(r.send),
      receive: moneyToWire(r.receive),
      createdAt: r.createdAt.toISOString(),
      actions: [...customerActionsFor(r.status)],
    };
  }

  function buildQuote(send: Money, type: Quote['type'], issued: Date): Quote {
    const fee: Money = { minor: BigInt(fx.SAMPLE_FEE_GBP_MINOR), currency: 'GBP' };
    const receive = convertFloor(send, fx.SAMPLE_RATE_GBP_NGN, 'NGN'); // BR-MN-03 floor
    return quoteSchema.parse({
      id: crypto.randomUUID(),
      type,
      corridorCode: 'GB-NG-BANK',
      send: moneyToWire(send),
      receive: moneyToWire(receive),
      fee: moneyToWire(fee),
      total: moneyToWire({ minor: send.minor + fee.minor, currency: 'GBP' }),
      customerRate: fx.SAMPLE_RATE_GBP_NGN,
      rateDisplay: fx.SAMPLE_RATE_GBP_NGN,
      deliveryEstimate: {
        text: 'Arrives in minutes',
        latestAt: new Date(issued.getTime() + 30 * 60_000).toISOString(),
      },
      expiresAt: new Date(issued.getTime() + LOCK_MINUTES * 60_000).toISOString(),
    });
  }

  return {
    async getTenantConfig() {
      return tenantConfigSchema.parse(fx.tenantConfig);
    },

    async listCorridors() {
      return fx.corridors.map((c) => corridorSchema.parse(c));
    },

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
      return fx.recipients.map((r) =>
        recipientSchema.parse({
          id: r.id,
          name: r.name,
          country: r.country,
          bankName: r.bankName,
          accountLast4: r.accountLast4,
          relationship: r.relationship,
          customerStatus: customerRecipientView(r.status),
        }),
      );
    },

    async listTransfers({
      limit = 50,
      cursor = null,
      filter = 'ALL',
      q = '',
      createdFrom,
    } = {}): Promise<Page<CustomerTransfer>> {
      const size = Math.min(Math.max(1, limit), MAX_LIMIT);
      const query = q.trim().toLowerCase();
      const ordered = [...records]
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .filter((r) => matchesFilter(filter, customerStatusView(r.status)))
        .filter((r) => !createdFrom || r.createdAt.getTime() >= createdFrom.getTime())
        .filter((r) => query === '' || matchesQuery(r, query));
      const start = cursor ? ordered.findIndex((r) => r.id === cursor) + 1 : 0;
      if (cursor && start === 0) throw new Error('invalid cursor');
      const slice = ordered.slice(start, start + size);
      const last = slice.at(-1);
      const nextCursor = last && start + size < ordered.length ? last.id : null;
      return pageSchema(customerTransferSchema).parse({ data: slice.map(serialise), nextCursor });
    },

    async getTransfer(id) {
      const record = records.find((r) => r.id === id);
      if (!record) return null;
      const t = serialise(record);
      return transferDetailSchema.parse({
        ...t,
        total: moneyToWire({
          minor: record.send.minor + BigInt(fx.SAMPLE_FEE_GBP_MINOR),
          currency: 'GBP',
        }),
        fee: moneyToWire({ minor: BigInt(fx.SAMPLE_FEE_GBP_MINOR), currency: 'GBP' }),
        rate: fx.SAMPLE_RATE_GBP_NGN,
        expectedBy: null,
        timeline: [{ label: t.customerStatus.label, at: t.createdAt }],
      });
    },

    async getReceipt(id) {
      const record = records.find((r) => r.id === id);
      if (record?.status !== 'COMPLETED') return null;
      const t = serialise(record);
      const total = moneyToWire({
        minor: record.send.minor + BigInt(fx.SAMPLE_FEE_GBP_MINOR),
        currency: 'GBP',
      });
      return receiptSchema.parse({
        id: t.id,
        ref: t.ref,
        recipient: t.recipient,
        send: t.send,
        fee: moneyToWire({ minor: BigInt(fx.SAMPLE_FEE_GBP_MINOR), currency: 'GBP' }),
        total,
        paid: total,
        rate: fx.SAMPLE_RATE_GBP_NGN,
        receive: t.receive,
        payInMethod: 'OPEN_BANKING',
        deliveredAt: t.createdAt,
      });
    },

    async createIndicativeQuote({ send, to }) {
      if (send.currency !== 'GBP' || to !== 'NGN')
        throw new Error('mock corridor is GBP → NGN only');
      if (send.minor <= 0n) throw new Error('send amount must be positive');
      const quote = buildQuote(send, 'INDICATIVE', now());
      issuedQuotes.set(quote.id, quote);
      return quote;
    },

    async createTransfer(input, idempotencyKey) {
      const body = canonical(input);
      const previous = idempotency.get(idempotencyKey);
      if (previous) {
        if (previous.body !== body) {
          throw new ApiError(
            'IDEMPOTENCY_CONFLICT',
            409,
            'Idempotency-Key reused with a different body',
          );
        }
        return previous.result;
      }

      const indicative = issuedQuotes.get(input.indicativeQuoteId);
      if (!indicative) throw new ApiError('NOT_FOUND', 404, 'Quote not found');
      const at = now();
      if (new Date(indicative.expiresAt).getTime() <= at.getTime()) {
        throw new ApiError('QUOTE_EXPIRED', 409, 'Quote expired: get a new quote');
      }
      if (!customerRecipientView(recipientOf(input.recipientId).status).canSend) {
        throw new ApiError('RECIPIENT_NOT_READY', 422, 'Recipient is not verified yet (C7-05)');
      }
      if (indicative.send.minor > BigInt(fx.limits.remaining.amountMinor)) {
        throw new ApiError('LIMIT_EXCEEDED', 422, 'Over the remaining monthly allowance');
      }
      if (input.purpose === 'OTHER' && !input.purposeDetail?.trim()) {
        throw new ApiError('VALIDATION', 422, 'Purpose detail is required for OTHER (BR-TR-02)');
      }

      // Quotes are immutable: locking issues a NEW quote snapshot (rule 8, C7-07).
      const locked = buildQuote(indicative.send, 'LOCKED', at);
      const record: TransferRecord = {
        id: crypto.randomUUID(),
        refSuffix: crypto.randomUUID().replaceAll('-', '').slice(0, 6).toUpperCase(),
        status: 'AWAITING_PAYMENT',
        recipientId: input.recipientId,
        send: locked.send,
        receive: locked.receive,
        createdAt: at,
        lockedQuote: locked,
      };
      records.push(record);
      const result = createdTransferSchema.parse({
        ...serialise(record),
        quote: quoteToWire(locked),
        lockExpiresAt: locked.expiresAt,
      });
      idempotency.set(idempotencyKey, { body, result });
      return result;
    },

    async cancelTransfer(id) {
      const record = records.find((r) => r.id === id);
      if (!record) throw new ApiError('NOT_FOUND', 404, 'Transfer not found');
      if (!customerActionsFor(record.status).includes('CANCEL')) {
        throw new ApiError('ACTION_NOT_ALLOWED', 409, 'This transfer can no longer be cancelled');
      }
      record.status = 'CANCELLED';
      return customerTransferSchema.parse(serialise(record));
    },
  };
}
