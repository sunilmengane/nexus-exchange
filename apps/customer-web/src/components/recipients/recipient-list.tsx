'use client';
// story: C6-01 · screen: W03 (docs/mockups/screens/W03-recipients.png)
// Saved recipients with bank, masked account and relationship; search by name, bank or last
// digits. "Send" appears only for recipients the server says can be paid (C7-05); others show their
// customer status (07 §7 via customerStatus, rule 12).
import { hasMessage, t, type MessageKey } from '@nexus/i18n';
import {
  Button,
  EmptyState,
  InitialsAvatar,
  StatusChip,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@nexus/ui';
import { Search, Send } from 'lucide-react';
import NextLink from 'next/link';
import { useId, useMemo, useState } from 'react';
import type { Recipient } from '../../lib/api/schemas';

const RELATIONSHIP: Record<Recipient['relationship'], MessageKey> = {
  FAMILY: 'recipient.relationship.FAMILY',
  FRIEND: 'recipient.relationship.FRIEND',
  BUSINESS: 'recipient.relationship.BUSINESS',
  SELF: 'recipient.relationship.SELF',
  OTHER: 'recipient.relationship.OTHER',
};

export function matchesRecipient(recipient: Recipient, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === '') return true;
  return (
    recipient.name.toLowerCase().includes(q) ||
    recipient.bankName.toLowerCase().includes(q) ||
    (/^\d+$/.test(q) && recipient.accountLast4.includes(q))
  );
}

function statusLabel(recipient: Recipient): string {
  const key = `recipient.status.${recipient.customerStatus.label}`;
  // An unknown label from a newer server falls back to a neutral word, never a raw key.
  return hasMessage(key) ? t(key) : t('recipient.status.unavailable');
}

export function RecipientList({ recipients }: { recipients: readonly Recipient[] }) {
  const [query, setQuery] = useState('');
  const searchId = useId();
  const visible = useMemo(
    () => recipients.filter((r) => matchesRecipient(r, query)),
    [recipients, query],
  );

  if (recipients.length === 0) {
    return <EmptyState title={t('recipients.empty.title')} body={t('recipients.empty.body')} />;
  }

  return (
    <>
      <div className="mb-3.5 max-w-md">
        <label htmlFor={searchId} className="sr-only">
          {t('recipients.search.label')}
        </label>
        <div className="bg-card text-muted-foreground flex h-10 items-center gap-2 rounded-[10px] border px-3 focus-within:outline-3 focus-within:outline-ring">
          <Search className="size-4 shrink-0" aria-hidden="true" />
          <input
            id={searchId}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('recipients.search.label')}
            autoComplete="off"
            className="text-foreground h-full w-full bg-transparent text-sm outline-none"
          />
        </div>
      </div>
      <p className="sr-only" role="status">
        {t('recipients.search.results', {
          shown: String(visible.length),
          total: String(recipients.length),
        })}
      </p>

      <div className="bg-card overflow-hidden rounded-lg border">
        {visible.length === 0 ? (
          <EmptyState title={t('recipients.search.none', { query: query.trim() })} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('recipients.column.name')}</TableHead>
                <TableHead>{t('recipients.column.bank')}</TableHead>
                <TableHead>{t('recipients.column.account')}</TableHead>
                <TableHead>{t('recipients.column.relationship')}</TableHead>
                <TableHead>
                  <span className="sr-only">{t('recipients.column.action')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <div className="flex items-center gap-2.5">
                      <InitialsAvatar name={r.name} tone="info" />
                      <span className="font-semibold">{r.name}</span>
                      <span className="text-muted-foreground text-xs font-semibold">
                        ({r.country})
                      </span>
                    </div>
                  </TableCell>
                  <TableCell>{r.bankName}</TableCell>
                  <TableCell className="tabular-nums">
                    <span aria-hidden="true">••••</span>
                    <span className="sr-only">{t('recipients.account.endingIn')} </span>
                    {r.accountLast4}
                  </TableCell>
                  <TableCell>{t(RELATIONSHIP[r.relationship])}</TableCell>
                  <TableCell className="text-right">
                    {r.customerStatus.canSend ? (
                      <Button asChild variant="outline" size="sm">
                        <NextLink
                          href={`/send?to=${encodeURIComponent(r.id)}`}
                          aria-label={t('recipients.sendTo', { name: r.name })}
                        >
                          <Send aria-hidden="true" />
                          {t('recipients.send')}
                        </NextLink>
                      </Button>
                    ) : (
                      <StatusChip tone={r.customerStatus.tone}>{statusLabel(r)}</StatusChip>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    </>
  );
}
