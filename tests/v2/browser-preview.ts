import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { testBudget } from '../../server/src/test-budget.js'

const vite = 'node_modules/vite/bin/vite.js'
const exec = promisify(execFile)
let build: Promise<void> | undefined

async function buildPreview(dir: string, ready: string) {
  await exec(process.execPath, [vite, 'build', '--outDir', dir, '--emptyOutDir', '--logLevel', 'error'], {
    env: { ...process.env, NODE_ENV: 'production' },
    timeout: testBudget(180_000),
  })
  await writeFile(ready, '')
}

export async function browserPreviewArgs(port: string | number): Promise<string[]> {
  const root = process.env.VIDEOBOOK_TEST_UI_DIR
  const address = ['--host', '127.0.0.1', '--port', String(port), '--strictPort']
  if (!root) return [vite, ...address]
  const dir = join(root, process.env.VITEST_POOL_ID ?? '0')
  const ready = join(dir, '.built')
  if (!existsSync(ready)) {
    build ??= buildPreview(dir, ready).finally(() => { build = undefined })
    await build
  }
  return [vite, 'preview', '--outDir', dir, ...address]
}
