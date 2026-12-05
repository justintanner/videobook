import { defineConfig } from 'vitest/config'
import e2eConfig from './vitest.e2e.config'

export default defineConfig({
  ...e2eConfig,
  test: {
    ...e2eConfig.test,
    include: ['{src,server/src,extension/src,tests,scripts}/**/*.model.test.{ts,tsx}'],
    env: { ...e2eConfig.test?.env, VIDEOBOOK_MODEL_DOWNLOAD: 'disabled' },
    fileParallelism: false,
  },
})
