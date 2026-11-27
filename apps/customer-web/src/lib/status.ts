// story: P19-05 · Customer status label for a transfer, from the server's customerStatus (07 §1.1).
import { hasMessage, t } from '@nexus/i18n';
import type { CustomerTransfer } from './api/schemas';

export function statusText(transfer: Pick<CustomerTransfer, 'customerStatus'>): string {
  const key = `transfer.status.${transfer.customerStatus.label}`;
  // An unknown label from a newer server falls back to a neutral word rather than a raw key.
  return hasMessage(key) ? t(key) : t('transfer.status.processing');
}
