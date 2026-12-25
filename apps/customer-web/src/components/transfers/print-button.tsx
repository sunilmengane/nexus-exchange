'use client';
// story: C11-03 · screen: M16 · "Download receipt": the browser's print, which saves it as a PDF
// (a server-made PDF and the email attachment wait for OQ-100).
import { t } from '@nexus/i18n';
import { Button } from '@nexus/ui';
import { Download } from 'lucide-react';

export function PrintButton() {
  return (
    <Button variant="ghost" size="lg" onClick={() => window.print()}>
      <Download className="size-4" aria-hidden="true" />
      {t('receipt.download')}
    </Button>
  );
}
