import { defineConfig, configDefaults } from 'vitest/config';
import path from 'node:path';
import { testBudget, testTimeScale, testWorkers } from './server/src/test-budget';

// Benign prefixes stripped even from failing-test console output.
// Keep this list tiny so real diagnostics stay visible.
const BENIGN_TEST_CONSOLE_PREFIXES = [
  '[mcp] ',
] as const;

const TEST_TIME_SCALE = testTimeScale();

export default defineConfig({
  // Mirror vite.config.ts's `@` → src alias so tests can import src modules
  // (and modules that themselves import via `@/`). vitest.config.ts is a
  // standalone config and does not inherit vite.config.ts's resolve settings.
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
    },
  },
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'json-summary', 'html'],
      reportsDirectory: 'coverage',
      include: [
        'src/**/*.{ts,tsx}',
        'server/src/**/*.ts',
        'extension/src/**/*.ts',
      ],
      exclude: [
        '**/*.test.{ts,tsx}',
        '**/*.e2e.test.ts',
        '**/*.d.ts',
      ],
    },
    globalSetup: ['./vitest.global-setup.ts'],
    // Media tests launch multithreaded FFmpeg encoders, so four Vitest workers
    // can exhaust the smaller GitHub runner even though each test is isolated.
    // Two workers retain file parallelism without oversubscribing encoders.
    // GitHub Actions keeps that cap; local runs scale with cores and the
    // 1-minute load average (server/src/test-budget.ts). A local CI=true env
    // var does not imply the runner cap. E2E uses its own worker policy.
    fileParallelism: true,
    maxWorkers: testWorkers(),
    env: { VIDEOBOOK_TEST_TIME_SCALE: String(TEST_TIME_SCALE) },
    include: ['{src,server/src,extension/src,tests,scripts}/**/*.test.{ts,tsx}'],
    exclude: ['**/*.{e2e,model,live}.test.{ts,tsx}', ...configDefaults.exclude],
    setupFiles: ['./vitest.setup.ts'],
    // Hide console output from passing tests. Failing tests still print
    // logs; onConsoleLog only strips a tiny allowlist of known-benign lines.
    silent: 'passed-only',
    onConsoleLog(log) {
      return !BENIGN_TEST_CONSOLE_PREFIXES.some((prefix) => log.startsWith(prefix));
    },
    testTimeout: testBudget(30_000, TEST_TIME_SCALE),
    // Per-test afterEach now waits for leaked jobs (vb-2ky4.4) instead of
    // letting the next beforeEach absorb a 30–60s runner drain.
    hookTimeout: testBudget(15_000, TEST_TIME_SCALE),
    expect: { poll: { timeout: testBudget(1_000, TEST_TIME_SCALE) } },
  },
});
