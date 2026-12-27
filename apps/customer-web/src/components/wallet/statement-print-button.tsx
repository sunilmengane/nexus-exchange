'use client';
// story: C9-05, C12-01 · "Print or save as PDF": the browser's print (no PDF library, OQ-270).
import { t } from '@nexus/i18n';
import { Button } from '@nexus/ui';
import { Printer } from 'lucide-react';

export function StatementPrintButton() {
  return (
    <Button variant="outline" onClick={() => window.print()} className="print:hidden">
      <Printer className="size-4" aria-hidden="true" />
      {t('statement.print')}
    </Button>
  );
}
