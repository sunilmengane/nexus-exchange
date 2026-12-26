/**
 * Module boundaries (08 §3-4, CLAUDE.md rule 13). Runs in `pnpm lint`.
 * The service-client rule (G-SB-04): only packages/db/admin talks to Supabase with the service key,
 * and only the API's wiring (apps/api/src/index.ts) may import it (C2-05).
 */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'core-is-pure',
      comment: 'packages/core is framework-free domain code with no I/O (08 §3).',
      severity: 'error',
      from: { path: '^packages/core/' },
      to: {
        path: [
          '^apps/',
          '^packages/(db|api-contract|ui|ui-native|test-utils|i18n)/',
          '^(node:)?(fs|net|http|https|http2|child_process|dgram|dns|tls|cluster|worker_threads)(/|$)',
        ],
      },
    },
    {
      name: 'packages-never-import-apps',
      severity: 'error',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },
    {
      name: 'apps-never-import-each-other',
      severity: 'error',
      from: { path: '^apps/([^/]+)/' },
      to: { path: '^apps/', pathNot: '^apps/$1/' },
    },
    {
      name: 'module-boundaries',
      comment: 'An API module uses another module only through its index.ts (rule 13).',
      severity: 'error',
      from: { path: '^apps/api/src/modules/([^/]+)/' },
      to: {
        path: '^apps/api/src/modules/[^/]+/',
        pathNot: ['^apps/api/src/modules/$1/', '^apps/api/src/modules/[^/]+/index\\.ts$'],
      },
    },
    {
      name: 'service-client-only-from-api-entry',
      comment:
        'The Supabase service role client (@nexus/db/admin) is created only in packages/db/admin and ' +
        'wired only by the API entry point (G-SB-04, C2-01); modules get the AuthAdmin interface.',
      severity: 'error',
      from: { pathNot: ['^packages/db/', '^apps/api/src/index\\.ts$'] },
      to: { path: '^packages/db/src/admin\\.ts$' },
    },
    {
      name: 'platform-db-only-in-platform-code',
      comment:
        'withPlatform() / the app_platform pool (@nexus/db/platform) only in platform modules, ' +
        'platform routes and workers (08 §7, P22-02). Module list: OQ-63 default.',
      severity: 'error',
      from: {
        pathNot: [
          '^packages/db/',
          '^apps/api/src/http/platform/',
          '^apps/api/src/worker/',
          '^apps/api/src/modules/(platform-settings|integrations|jobs|reconciliation|reporting|billing|audit)/',
        ],
      },
      to: { path: '^packages/db/src/platform\\.ts$' },
    },
    {
      name: 'service-client-only-in-api-wiring',
      comment:
        'The Supabase service (admin) client, @nexus/db/admin, only in the API entry point, which ' +
        'hands narrow functions (setPassword) to the modules (G-SB-04, C2-05).',
      severity: 'error',
      from: { pathNot: ['^packages/db/', '^apps/api/src/index\\.ts$'] },
      to: { path: '^packages/db/src/admin\\.ts$' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)(\\.next|\\.turbo|dist|node_modules)/' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
      extensions: ['.ts', '.tsx', '.js', '.json'],
    },
  },
};
