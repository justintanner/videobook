import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPOSITORY = 'https://github.com/anabologyco-maker/claudia-bot'
const ENGINE_ENTRIES = ['index.html', 'src', 'fonts', 'README.md', 'DEVICES.md']
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const target = join(root, 'server', 'src', 'remotion', 'public', 'lyric-engine')

async function listFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  const nested = await Promise.all(entries.map((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? listFiles(path) : [path]
  }))
  return nested.flat()
}

async function hashFiles(dir) {
  const files = (await listFiles(dir)).map((path) => relative(dir, path).split(sep).join('/')).filter((path) => path !== 'VENDORED.json').sort()
  const hashes = {}
  for (const file of files) {
    hashes[file] = createHash('sha256').update(await readFile(join(dir, file))).digest('hex')
  }
  return hashes
}

const [checkout, commit] = process.argv.slice(2)
if (!checkout || !commit) {
  process.stderr.write('usage: node scripts/vendor-lyric-engine.mjs <claudia checkout> <commit>\n')
  process.exit(2)
}
const head = execFileSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
if (head !== commit) {
  process.stderr.write(`the checkout is at ${head}, not ${commit}: check out ${commit} first\n`)
  process.exit(1)
}
await rm(target, { recursive: true, force: true })
await mkdir(target, { recursive: true })
for (const entry of ENGINE_ENTRIES) {
  await cp(join(checkout, 'engine', entry), join(target, entry), { recursive: true })
}
await cp(join(checkout, 'LICENSE'), join(target, 'LICENSE'))
const files = await hashFiles(target)
await writeFile(join(target, 'VENDORED.json'), `${JSON.stringify({ repository: REPOSITORY, commit, files }, null, 2)}\n`)
process.stdout.write(`vendored ${Object.keys(files).length} files from ${REPOSITORY} at ${commit}\n`)
