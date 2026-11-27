// One Vitest run for the whole repo. Single test: pnpm test <file> -t "<name>".
// `unit` runs *.test.ts in Node; `dom` runs *.test.tsx (React components) in jsdom.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['{apps,packages}/*/src/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'dom',
          include: ['{apps,packages}/*/src/**/*.test.tsx'],
          environment: 'jsdom',
        },
      },
    ],
  },
});
