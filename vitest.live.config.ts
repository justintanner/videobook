import { defineConfig } from 'vitest/config'
import { testBudget, testTimeScale } from './server/src/test-budget'

const scale = testTimeScale()

export default defineConfig({
  test: {
    include: ['{src,server/src,extension/src,tests,scripts}/**/*.live.test.{ts,tsx}'],
    globalSetup: ['./vitest.global-setup.ts'],
    fileParallelism: false,
    env: { VIDEOBOOK_TEST_TIME_SCALE: String(scale) },
    testTimeout: testBudget(600_000, scale),
    hookTimeout: testBudget(90_000, scale),
    silent: 'passed-only',
  },
})
