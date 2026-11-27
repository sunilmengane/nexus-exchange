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
