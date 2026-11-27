// One Vitest run for the whole repo. Single test: pnpm test <file> -t "<name>".
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{apps,packages}/*/src/**/*.test.{ts,tsx}'],
  },
});
