// story: P19-01-T1 · screen: placeholder
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { t } from '@nexus/i18n';
import '@nexus/ui/tokens.css';
import '@nexus/ui/base.css';

export const metadata: Metadata = {
  title: `${t('placeholder.title')} · ${t('placeholder.customerWeb.subtitle')}`,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
