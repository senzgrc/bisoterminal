import { defineConfig } from 'vitest/config';
import path from 'node:path';

// These measure speed, so they run last and one at a time, without other tests beside them.
const speed = ['tests/fresh-data-data.test.ts', 'tests/search-suggestions.test.ts'];

export default defineConfig({
  test: {
    environment: 'node',
    projects: [
      {
        extends: true,
        test: {
          name: 'main',
          include: ['tests/**/*.test.ts'],
          exclude: ['node_modules/**', ...speed],
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: 'speed',
          include: speed,
          fileParallelism: false,
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
});
