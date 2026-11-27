// story: P19-05 · console root layout: fonts and design tokens.
import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import type { ReactNode } from 'react';
import { t } from '@nexus/i18n';
import './globals.css';

// Self-hosted at build time by next/font: no request to Google from the browser.
const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });

export const metadata: Metadata = {
  title: { template: `%s · ${t('console.title')}`, default: t('console.title') },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body>{children}</body>
    </html>
  );
}
