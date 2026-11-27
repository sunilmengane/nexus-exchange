// Next.js 15 customer portal (tenant-branded). See docs/specs/23.
import type { NextConfig } from 'next';

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@nexus/i18n', '@nexus/ui'],
};

export default config;
