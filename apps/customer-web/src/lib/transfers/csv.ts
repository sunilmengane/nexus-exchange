// story: C11-06 · screen: W04 "Export CSV" (up to 12 months, 23 §0.2)
// Builds the customer's activity CSV. Amounts are exact decimals from @nexus/core; statuses are the
// customer labels (rule 12); cells are quoted and neutralised against spreadsheet formula injection.
import { toDecimalString } from '@nexus/core';
import { t } from '@nexus/i18n';
import type { CustomerTransfer } from '../api/schemas';
import { statusText } from '../status';

/** Byte-order mark: tells spreadsheet apps the file is UTF-8 (names like "Adébáyọ̀"). */
const BOM = String.fromCharCode(0xfeff);

/** C11-06: the export covers at most the last 12 months. */
export function exportWindowStart(now: Date): Date {
  const start = new Date(now);
  start.setUTCFullYear(start.getUTCFullYear() - 1);
  return start;
}

/**
 * Quotes a cell (RFC 4180) and stops spreadsheets executing it: a cell that starts with = + - @ tab
 * or carriage return is prefixed with an apostrophe (OWASP CSV injection guidance).
 */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function transfersToCsv(transfers: readonly CustomerTransfer[]): string {
  const header = [
    t('activity.csv.reference'),
    t('activity.csv.createdAt'),
    t('transfer.column.recipient'),
    t('recipients.column.bank'),
    t('transfer.column.youSent'),
    t('activity.csv.sentCurrency'),
    t('transfer.column.theyGot'),
    t('activity.csv.receivedCurrency'),
    t('transfer.column.status'),
  ];
  const rows = transfers.map((tr) => [
    tr.ref,
    tr.createdAt,
    tr.recipient.name,
    tr.recipient.bankName ?? '',
    toDecimalString(tr.send),
    tr.send.currency,
    toDecimalString(tr.receive),
    tr.receive.currency,
    statusText(tr),
  ]);
  // CRLF line endings (RFC 4180) and a BOM so spreadsheet apps read UTF-8 names correctly.
  return `${BOM}${[header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

export function exportFileName(now: Date): string {
  return `nexus-activity-${now.toISOString().slice(0, 10)}.csv`;
}
