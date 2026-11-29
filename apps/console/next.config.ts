// Next.js 15 tenant console and super admin console. See docs/specs/23.
import type { NextConfig } from 'next';

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@nexus/i18n', '@nexus/ui', '@nexus/web-auth'],
};

export default config;
