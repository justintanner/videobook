import { defineConfig } from 'vitest/config';
import path from 'node:path';
import { testBudget, testTimeScale } from './server/src/test-budget';

const BENIGN_TEST_CONSOLE_PREFIXES = [
  '[mcp] ',
] as const;

const TEST_TIME_SCALE = testTimeScale();

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
    },
  },
  test: {
    globalSetup: ['./vitest.global-setup.ts'],
    fileParallelism: true,
    maxWorkers: 2,
    env: { VIDEOBOOK_TEST_TIME_SCALE: String(TEST_TIME_SCALE) },
    include: ['{src,server/src,extension/src,tests,scripts}/**/*.e2e.test.{ts,tsx}'],
    setupFiles: ['./vitest.setup.ts'],
    // Same silencing policy as the root suite (vb-2ky4.5).
    silent: 'passed-only',
    onConsoleLog(log) {
      return !BENIGN_TEST_CONSOLE_PREFIXES.some((prefix) => log.startsWith(prefix));
    },
    testTimeout: 600_000,
    hookTimeout: testBudget(30_000, TEST_TIME_SCALE),
  },
});
