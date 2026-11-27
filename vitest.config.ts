// One Vitest run for the whole repo. Single test: pnpm test <file> -t "<name>".
// `unit` runs *.test.ts in Node; `dom` runs *.test.tsx (React components) in jsdom.
// `integration` (*.integration.test.ts) needs the local Supabase stack and runs only through
// `pnpm test:integration` (CI job test-integration), never in `pnpm test`.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['{apps,packages}/*/src/**/*.test.ts'],
          exclude: ['**/*.integration.test.ts', '**/node_modules/**'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'integration',
          include: ['{apps,packages}/*/src/**/*.integration.test.ts'],
          environment: 'node',
          // One file at a time: tests share the local database.
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
      {
        // The Next.js apps' tsconfig sets "jsx": "preserve" (Next compiles JSX itself). Tests need it
        // compiled, so the dom project sets the automatic React runtime explicitly.
        oxc: { jsx: { runtime: 'automatic', importSource: 'react' } },
        test: {
          name: 'dom',
          include: ['{apps,packages}/*/src/**/*.test.tsx'],
          environment: 'jsdom',
        },
      },
    ],
  },
});
