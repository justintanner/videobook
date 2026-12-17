import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, copyFile, cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { testBudget } from '../server/src/test-budget.js'

const execFileAsync = promisify(execFile)
const VERSION = '1.2.3'
const NOTES = '- Cleaned up after the GitHub release\n'
const RUN_URL = 'https://github.com/justintanner/videobook/actions/runs/'
const BOX_TARBALL = `box tarball ${VERSION}\n`
const RUNNER_TARBALL = `runner tarball ${VERSION}\n`
const EXPECTED_GATES = ['lint', 'check:dead-code', 'typecheck:test', 'test', 'test:pack-install']
let suiteRoot: string

const FAKE_PRELUDE = String.raw`
const { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } = require('node:fs')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { dirname, join } = require('node:path')
const state = process.env.FAKE_STATE
const args = process.argv.slice(2)
const flag = (name) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}
const nextCount = (name) => {
  const file = join(state, 'count-' + name)
  const count = existsSync(file) ? Number(readFileSync(file, 'utf8')) + 1 : 1
  writeFileSync(file, String(count))
  return count
}
const shouldFailSpec = (counterName, spec) => {
  if (!spec) return null
  const [kind, rawLimit] = spec.split(':')
  const limit = Number(rawLimit || '0')
  const count = nextCount(counterName)
  return count <= limit ? kind : null
}
const integrity = (path) => 'sha512-' + createHash('sha512').update(readFileSync(path)).digest('base64')
const originStable = () => {
  try {
    return execFileSync('git', ['--git-dir', process.env.FAKE_ORIGIN, 'rev-parse', '--verify', '--quiet', 'refs/heads/stable'], { encoding: 'utf8' }).trim()
  } catch {
    return null
  }
}
const record = (tool) => appendFileSync(join(state, 'calls.jsonl'), JSON.stringify({ tool, args, stable: originStable() }) + '\n')
const refuse = (tool, detail) => {
  process.stderr.write('unexpected ' + tool + ' ' + args.join(' ') + (detail ? ' (' + detail + ')' : '') + '\n')
  process.exit(1)
}
`

const FAKE_NPM = String.raw`
record('npm')
const registry = join(state, 'registry')
if (args[0] === 'view') {
  const failKind = shouldFailSpec('npm-view-fail', process.env.FAKE_NPM_VIEW_FAILURES)
    || (existsSync(join(state, 'publish-attempted'))
      ? shouldFailSpec('npm-post-view-fail', process.env.FAKE_NPM_POST_PUBLISH_VIEW_FAILURES)
      : null)
  if (failKind === '503') {
    process.stderr.write('npm error code E503\nnpm error 503 Service Unavailable\n')
    process.exit(1)
  }
  if (failKind === 'bare') {
    process.exit(1)
  }
  if (!existsSync(registry)) {
    process.stderr.write('npm error code E404\n')
    process.exit(1)
  }
  const delayPolls = Number(process.env.FAKE_NPM_REGISTRY_E404_POLLS || '0')
  if (delayPolls > 0 && nextCount('npm-registry-e404') <= delayPolls) {
    process.stderr.write('npm error code E404\n')
    process.exit(1)
  }
  process.stdout.write(readFileSync(registry, 'utf8') + '\n')
} else if (args[0] === 'run' && args[1] === 'test:pack-install') {
  if (process.env.FAKE_NPM_FAIL_GATE === 'test:pack-install') {
    process.stderr.write('gate test:pack-install failed\n')
    process.exit(1)
  }
  const version = JSON.parse(readFileSync('server/package.json', 'utf8')).version
  mkdirSync(flag('--artifact-dir'), { recursive: true })
  writeFileSync(join(flag('--artifact-dir'), 'videobook-' + version + '.tgz'), 'box tarball ' + version + '\n')
} else if (args[0] === 'run') {
  if (process.env.FAKE_NPM_FAIL_GATE === args[1]) {
    process.stderr.write('gate ' + args[1] + ' failed\n')
    process.exit(1)
  }
  if (args[1] === 'test' && process.env.FAKE_NPM_PUBLISHED_ELSEWHERE) writeFileSync(registry, process.env.FAKE_NPM_PUBLISHED_ELSEWHERE)
} else if (args[0] === 'whoami') {
  process.stdout.write('release-bot\n')
} else if (args[0] === 'publish') {
  if (!args.includes('--dry-run')) {
    const markerPath = join(dirname(args[1]), 'token-published')
    writeFileSync(
      join(state, 'token-marker-before-publish'),
      existsSync(markerPath) ? readFileSync(markerPath, 'utf8').trim() : 'MISSING',
    )
    writeFileSync(join(state, 'publish-attempted'), '1')
    if (process.env.FAKE_NPM_PUBLISH_FAIL === '1') {
      process.stderr.write('npm error code E503\n')
      process.exit(1)
    }
    if (process.env.FAKE_NPM_PUBLISH_SKIP_REGISTRY !== '1') {
      writeFileSync(registry, integrity(args[1]))
    }
  }
} else if (args[0] === 'install') {
  if (process.env.FAKE_NPM_INSTALL === 'fail') process.exit(1)
  const version = args[2].split('@')[1]
  mkdirSync(join(flag('--prefix'), 'bin'), { recursive: true })
  writeFileSync(join(flag('--prefix'), 'bin', 'videobook'), '#!/bin/sh\necho "videobook ' + version + ' (registry)"\n', { mode: 0o755 })
} else {
  refuse('npm')
}
`

const FAKE_GH = String.raw`
record('gh')
const runsFile = join(state, 'runs.json')
const runs = existsSync(runsFile) ? JSON.parse(readFileSync(runsFile, 'utf8')) : []
const field = (name) => args.find((arg, index) => args[index - 1] === '-f' && arg.startsWith(name + '='))?.slice(name.length + 1)
const artifactDir = (id) => join(state, 'artifacts', String(id))
const defaultFailedStep = { preflight: 'Require an npm trusted publisher', publish: 'Pack, install globally, and smoke-test the CLI under npm 12' }

if (args[0] === 'api' && args[1].endsWith('/environments/npm-publish')) {
  const envCall = nextCount('gh-env')
  const failKind = shouldFailSpec('gh-env-fail', process.env.FAKE_GH_ENV_FAILURES)
  if (failKind) {
    process.stderr.write('gh: Bad Gateway (HTTP ' + failKind + ')\n')
    process.exit(1)
  }
  const missingOnCall = Number(process.env.FAKE_GH_ENV_MISSING_ON_CALL || '0')
  if (process.env.FAKE_GH_ENVIRONMENT !== 'present' || (missingOnCall > 0 && envCall >= missingOnCall)) {
    process.stderr.write('gh: Not Found (HTTP 404)\n')
    process.exit(1)
  }
  process.stdout.write('npm-publish\n')
} else if (args[0] === 'api' && args[1].includes('/actions/artifacts?name=videobook-npm-package')) {
  const artifacts = runs
    .filter((run) => existsSync(artifactDir(run.id)))
    .map((run) => ({ name: 'videobook-npm-package', expired: false, workflow_run: { id: run.id, head_sha: run.sha } }))
  process.stdout.write(JSON.stringify({ total_count: artifacts.length, artifacts }))
} else if (args[0] === 'workflow' && args[1] === 'run') {
  const mode = field('mode')
  const dispatchFail = process.env.FAKE_GH_DISPATCH_FAIL
  if (dispatchFail === 'all' || dispatchFail === mode) {
    process.stderr.write('gh: HTTP 502 Bad Gateway\n')
    process.exit(1)
  }
  const upper = mode.toUpperCase()
  const statesRaw = process.env['FAKE_GH_' + upper + '_STATES'] || ''
  const pendingStates = statesRaw ? statesRaw.split(',').filter(Boolean) : []
  const neverCompletes = process.env['FAKE_GH_' + upper + '_NEVER_COMPLETES'] === '1'
  const delayListPolls = Number(process.env['FAKE_GH_' + upper + '_LIST_DELAY_POLLS'] || process.env.FAKE_GH_DISPATCH_DELAY_POLLS || '0')
  const conclusion = process.env['FAKE_GH_' + upper] || 'success'
  const customStep = process.env['FAKE_GH_' + upper + '_FAILED_STEP']
  const customStepsRaw = process.env['FAKE_GH_' + upper + '_STEPS']
  const customSteps = customStepsRaw ? JSON.parse(customStepsRaw) : null
  const run = {
    id: 9001 + runs.length,
    mode,
    displayTitle: 'Release (' + mode + ')',
    sha: field('expect_sha'),
    version: field('expect_version'),
    conclusion,
    failedStep: customStep !== undefined ? customStep : defaultFailedStep[mode],
    steps: customSteps,
    pendingStates,
    neverCompletes,
    listDelaysRemaining: delayListPolls,
    status: neverCompletes ? 'in_progress' : pendingStates.length > 0 ? pendingStates[0] : 'completed',
  }
  writeFileSync(runsFile, JSON.stringify([...runs, run]))
  const reachedPublish = run.conclusion === 'success'
    || (Array.isArray(customSteps) && customSteps.some((step) => step.name === 'Publish package tarball via npm trusted publishing' && step.conclusion !== 'skipped'))
    || run.failedStep === 'Publish package tarball via npm trusted publishing'
  if (mode === 'publish' && reachedPublish && !neverCompletes) {
    mkdirSync(artifactDir(run.id), { recursive: true })
    const tarball = join(artifactDir(run.id), 'videobook-' + run.version + '.tgz')
    writeFileSync(tarball, 'runner tarball ' + run.version + '\n')
    if (run.conclusion === 'success' && process.env.FAKE_GH_SKIP_REGISTRY !== '1') {
      writeFileSync(join(state, 'registry'), process.env.FAKE_GH_REGISTRY || integrity(tarball))
    }
  }
  process.stdout.write('https://github.com/justintanner/videobook/actions/runs/' + run.id + '\n')
} else if (args[0] === 'run' && args[1] === 'list') {
  if (
    flag('--repo') !== 'justintanner/videobook'
    || flag('--workflow') !== 'release.yml'
    || flag('--branch') !== 'stable'
    || flag('--event') !== 'workflow_dispatch'
    || !flag('--commit')
    || !flag('--json')
  ) {
    refuse('gh', 'missing required run list flags')
  }
  const failKind = shouldFailSpec('gh-run-list-fail', process.env.FAKE_GH_RUN_LIST_FAILURES)
  if (failKind) {
    process.stderr.write('gh: HTTP ' + failKind + ' Server Error\n')
    process.exit(1)
  }
  let changed = false
  const visible = []
  for (const run of runs) {
    if (run.sha !== flag('--commit')) continue
    if (run.listDelaysRemaining && run.listDelaysRemaining > 0) {
      run.listDelaysRemaining -= 1
      changed = true
      continue
    }
    visible.push({
      databaseId: run.id,
      status: run.status || 'completed',
      conclusion: (run.status || 'completed') === 'completed' ? run.conclusion : null,
      displayTitle: run.displayTitle || ('Release (' + run.mode + ')'),
    })
  }
  if (changed) writeFileSync(runsFile, JSON.stringify(runs))
  process.stdout.write(JSON.stringify(visible))
} else if (args[0] === 'run' && args[1] === 'view') {
  if (flag('--repo') !== 'justintanner/videobook' || !flag('--json')) {
    refuse('gh', 'missing required run view flags')
  }
  const failKind = shouldFailSpec('gh-run-view-fail', process.env.FAKE_GH_RUN_VIEW_FAILURES)
  if (failKind) {
    process.stderr.write('gh: HTTP ' + failKind + ' Bad Gateway\n')
    process.exit(1)
  }
  const run = runs.find((candidate) => String(candidate.id) === args[2])
  if (!run) {
    process.stderr.write('gh: run not found\n')
    process.exit(1)
  }
  if (run.neverCompletes) {
    process.stdout.write(JSON.stringify({ status: 'in_progress', conclusion: null, displayTitle: run.displayTitle, jobs: [] }))
  } else if (Array.isArray(run.pendingStates) && run.pendingStates.length > 0) {
    const current = run.pendingStates.shift()
    run.status = run.pendingStates.length > 0 ? run.pendingStates[0] : 'completed'
    writeFileSync(runsFile, JSON.stringify(runs))
    process.stdout.write(JSON.stringify({ status: current, conclusion: null, displayTitle: run.displayTitle, jobs: [] }))
  } else {
    run.status = 'completed'
    writeFileSync(runsFile, JSON.stringify(runs))
    const steps = Array.isArray(run.steps)
      ? run.steps
      : run.conclusion === 'success'
        ? (run.mode === 'publish' ? [{ name: 'Publish package tarball via npm trusted publishing', conclusion: 'success' }] : [])
        : (run.failedStep ? [{ name: run.failedStep, conclusion: 'failure' }] : [])
    process.stdout.write(JSON.stringify({ status: 'completed', conclusion: run.conclusion, displayTitle: run.displayTitle, jobs: [{ steps }] }))
  }
} else if (args[0] === 'run' && args[1] === 'download') {
  if (flag('--repo') !== 'justintanner/videobook' || flag('--name') !== 'videobook-npm-package' || !flag('--dir')) {
    refuse('gh', 'missing required run download flags')
  }
  const failKind = shouldFailSpec('gh-download-fail', process.env.FAKE_GH_DOWNLOAD_FAILURES)
  if (failKind) {
    process.stderr.write('gh: HTTP ' + failKind + ' Artifact download error\n')
    process.exit(1)
  }
  if (!existsSync(artifactDir(args[2]))) process.exit(1)
  mkdirSync(flag('--dir'), { recursive: true })
  for (const name of readdirSync(artifactDir(args[2]))) copyFileSync(join(artifactDir(args[2]), name), join(flag('--dir'), name))
} else if (args[0] === 'release' && args[1] === 'create') {
  copyFileSync(flag('--notes-file'), process.env.FAKE_GH_NOTES)
  process.exit(Number(process.env.FAKE_GH_STATUS || '0'))
} else {
  refuse('gh')
}
`

const FAKE_OP = String.raw`
record('op')
if (process.env.FAKE_OP !== 'ok') process.exit(1)
process.stdout.write('npm_fake_release_test\n')
`

interface ReleaseFixture {
  root: string
  repo: string
}

type FixtureKind = 'published' | 'first-release' | 'later-release'
type Call = { tool: string; args: string[]; stable: string | null }
type ReleaseRun = { code: number; stdout: string; stderr: string; notes: string | null; leftovers: string[]; calls: Call[] }
type RemoteRefs = { stable: string | null; main: string | null; tag: string | null }

function gitFreeEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
}

async function gitOutput(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, env: gitFreeEnv(), timeout: testBudget(10_000) })
  return stdout.trim()
}

async function git(cwd: string, ...args: string[]): Promise<void> {
  await gitOutput(cwd, ...args)
}

async function executable(path: string, body: string): Promise<void> {
  await writeFile(path, body)
  await chmod(path, 0o755)
}

function integrityOf(content: string): string {
  return `sha512-${createHash('sha512').update(content).digest('base64')}`
}

async function seedRepository(root: string, kind: FixtureKind): Promise<void> {
  const repo = join(root, 'repo')
  await Promise.all(['repo/scripts', 'repo/server', 'repo/.github/workflows', 'bin', 'tmp', 'state'].map((dir) => mkdir(join(root, dir), { recursive: true })))
  await Promise.all([
    executable(join(root, 'bin', 'npm'), `#!${process.execPath}\n${FAKE_PRELUDE}${FAKE_NPM}`),
    executable(join(root, 'bin', 'gh'), `#!${process.execPath}\n${FAKE_PRELUDE}${FAKE_GH}`),
    executable(join(root, 'bin', 'op'), `#!${process.execPath}\n${FAKE_PRELUDE}${FAKE_OP}`),
  ])
  await git(root, 'init', '--quiet', '--bare', 'origin.git')
  await git(repo, 'init', '--quiet', '--initial-branch', 'main')
  await git(repo, 'config', 'user.email', 'release@example.test')
  await git(repo, 'config', 'user.name', 'Release test')
  await writeFile(join(repo, '.gitignore'), '.artifacts/\n')
  if (kind === 'later-release') await writeFile(join(repo, '.github', 'workflows', 'release.yml'), 'name: Release\n')
  await git(repo, 'add', '.')
  await git(repo, 'commit', '--quiet', '-m', 'Previous release')
  await git(repo, 'remote', 'add', 'origin', '../origin.git')
  await git(repo, 'push', '--quiet', 'origin', 'main:stable')
  await git(repo, 'commit', '--quiet', '--allow-empty', '-m', 'Prepare next release')
  if (kind !== 'published') await git(repo, 'push', '--quiet', 'origin', 'main')
  await copyFile('scripts/release.mjs', join(repo, 'scripts', 'release.mjs'))
  await copyFile('scripts/changelog-section.mjs', join(repo, 'scripts', 'changelog-section.mjs'))
  await writeFile(join(repo, '.github', 'workflows', 'release.yml'), 'name: Release\n')
  await writeFile(join(repo, 'server', 'package.json'), `${JSON.stringify({ name: 'videobook', version: VERSION })}\n`)
  await writeFile(join(repo, 'server', 'CHANGELOG.md'), `# Changelog\n\n## [${VERSION}] - 2026-11-12\n\n${NOTES}`)
  await git(repo, 'add', '.')
  await git(repo, 'commit', '--quiet', '-m', `Release ${VERSION}`)
  if (kind !== 'published') return
  await writeFile(join(root, 'state', 'registry'), 'sha512-published')
  await git(repo, 'tag', `v${VERSION}`)
  await git(repo, 'push', '--quiet', 'origin', 'main')
}

async function fixture(kind: FixtureKind): Promise<ReleaseFixture> {
  const root = await mkdtemp(join(suiteRoot, 'case-'))
  await cp(join(suiteRoot, kind), root, { recursive: true })
  return { root, repo: join(root, 'repo') }
}

async function publishedRepository(): Promise<ReleaseFixture> {
  return await fixture('published')
}

async function recordedCalls(root: string): Promise<Call[]> {
  const text = await readFile(join(root, 'state', 'calls.jsonl'), 'utf8').catch(() => '')
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Call)
}

async function runRelease(
  { root, repo }: ReleaseFixture,
  overrides: NodeJS.ProcessEnv = {},
  cliArgs: string[] = [VERSION, '--push'],
): Promise<ReleaseRun> {
  const rawEnv: Record<string, string | undefined> = {
    ...gitFreeEnv(),
    PATH: [join(root, 'bin'), process.env.PATH ?? ''].join(delimiter),
    TMPDIR: join(root, 'tmp'),
    FAKE_STATE: join(root, 'state'),
    FAKE_ORIGIN: join(root, 'origin.git'),
    FAKE_GH_NOTES: join(root, 'notes.md'),
    FAKE_GH_STATUS: '0',
    VIDEOBOOK_RELEASE_TEST_OVERRIDES: '1',
    VIDEOBOOK_RELEASE_DISPATCH_POLL_MS: '1',
    VIDEOBOOK_RELEASE_RUN_POLL_MS: '1',
    VIDEOBOOK_RELEASE_REGISTRY_POLL_MS: '1',
    VIDEOBOOK_RELEASE_RETRY_BASE_MS: '1',
    ...overrides,
  }
  const env = Object.fromEntries(
    Object.entries(rawEnv).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
  const before = (await recordedCalls(root)).length
  const result = await execFileAsync(process.execPath, ['scripts/release.mjs', ...cliArgs], { cwd: repo, env, timeout: testBudget(20_000) })
    .then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }))
    .catch((error: { code: number; stdout: string; stderr: string }) => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }))
  const leftovers = (await readdir(join(root, 'tmp'))).filter((name) => name.startsWith('videobook-release-'))
  const notes = await readFile(join(root, 'notes.md'), 'utf8').catch(() => null)
  return { ...result, notes, leftovers, calls: (await recordedCalls(root)).slice(before) }
}

async function remoteRefs({ root }: ReleaseFixture): Promise<RemoteRefs> {
  const ref = (name: string) => gitOutput(root, '--git-dir', 'origin.git', 'rev-parse', '--verify', '--quiet', name).catch(() => null)
  return { stable: await ref('refs/heads/stable'), main: await ref('refs/heads/main'), tag: await ref(`refs/tags/v${VERSION}^{commit}`) }
}

function argAfter(call: Call, name: string): string | undefined {
  const index = call.args.indexOf(name)
  return index < 0 ? undefined : call.args[index + 1]
}

function field(call: Call, name: string): string | undefined {
  return call.args.find((arg, index) => call.args[index - 1] === '-f' && arg.startsWith(`${name}=`))?.slice(name.length + 1)
}

function dispatches(calls: Call[]): Call[] {
  return calls.filter((call) => call.tool === 'gh' && call.args[0] === 'workflow' && call.args[1] === 'run')
}

function ghCalls(calls: Call[], command: string, subcommand: string): Call[] {
  return calls.filter((call) => call.tool === 'gh' && call.args[0] === command && call.args[1] === subcommand)
}

function npmCalls(calls: Call[], command: string): Call[] {
  return calls.filter((call) => call.tool === 'npm' && call.args[0] === command)
}

function isEnvironmentCheck(call: Call): boolean {
  return call.tool === 'gh' && call.args[0] === 'api' && call.args[1] === 'repos/justintanner/videobook/environments/npm-publish'
}

function releaseAsset(calls: Call[]): string | null {
  const create = calls.find((call) => call.tool === 'gh' && call.args[0] === 'release' && call.args[1] === 'create')
  const asset = create?.args[3]
  return asset && !asset.startsWith('--') ? asset : null
}

beforeAll(async () => {
  suiteRoot = await realpath(await mkdtemp(join(tmpdir(), 'vb-release-')))
  await Promise.all((['published', 'first-release', 'later-release'] as const).map((kind) => seedRepository(join(suiteRoot, kind), kind)))
}, testBudget(30_000))

afterAll(() => rm(suiteRoot, { recursive: true, force: true }))

describe('release --push', () => {
  it('removes the release notes directory after creating the GitHub release', async () => {
    const run = await runRelease(await publishedRepository())
    expect(run).toMatchObject({ code: 0, notes: NOTES, leftovers: [] })
    expect(run.stdout).toContain(`done: videobook@${VERSION} is on npm, v${VERSION} is pushed, and the GitHub release exists`)
  })

  it('removes the release notes directory when gh release create fails', async () => {
    const run = await runRelease(await publishedRepository(), { FAKE_GH_STATUS: '1' })
    expect(run).toMatchObject({ code: 1, notes: NOTES, leftovers: [] })
    expect(run.stderr).toContain(`gh release create v${VERSION} --title videobook ${VERSION} --notes-file`)
  })

  it.each(['HEAD', 'HEAD^'])('finishes a published release with local stable ahead of origin at %s', async (ref) => {
    const fixture = await publishedRepository()
    await git(fixture.repo, 'branch', 'stable', ref)
    expect(await runRelease(fixture)).toMatchObject({ code: 0, notes: NOTES })
    await git(fixture.repo, 'merge-base', '--is-ancestor', 'HEAD', 'origin/stable')
  })

  it('reaches the credential check on a gated retry with stable already at the release', async () => {
    const fixture = await publishedRepository()
    await git(fixture.repo, 'tag', '-d', `v${VERSION}`)
    await git(fixture.repo, 'branch', 'stable', 'HEAD')
    await rm(join(fixture.root, 'state', 'registry'))
    const run = await runRelease(fixture)
    expect(run.code).toBe(1)
    expect(run.stderr).toContain('Sign in to the 1Password CLI')
  })

  it('refuses to rewind a local stable containing commits beyond the published tag', async () => {
    const fixture = await publishedRepository()
    await git(fixture.repo, 'commit', '--quiet', '--allow-empty', '-m', 'Later work')
    await git(fixture.repo, 'branch', 'stable', 'HEAD')
    const run = await runRelease(fixture)
    expect(run.code).toBe(1)
    expect(run.stderr).toContain('Local stable')
    await git(fixture.repo, 'merge-base', '--is-ancestor', 'HEAD', 'stable')
  })

  it('refuses to rewind origin/stable even when local stable matches the release', async () => {
    const fixture = await publishedRepository()
    await git(fixture.repo, 'branch', 'stable', 'HEAD')
    await git(fixture.repo, 'commit', '--quiet', '--allow-empty', '-m', 'Newer remote release')
    await git(fixture.repo, 'push', '--quiet', 'origin', 'main:stable')
    const run = await runRelease(fixture)
    expect(run.code).toBe(1)
    expect(run.stderr).toContain('only moves by fast-forward')
  })
})

describe('release --push publish paths', () => {
  it('runs every box gate before moving stable, then dispatches preflight and publish and releases the workflow artifact', async () => {
    const release = await fixture('first-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const previous = (await remoteRefs(release)).stable
    const run = await runRelease(release, { FAKE_GH_ENVIRONMENT: 'present', FAKE_OP: 'ok' })
    expect(run).toMatchObject({ code: 0, notes: NOTES, leftovers: [] })
    expect(run.stdout).toContain(`publish path: Release workflow, because the preflight run ${RUN_URL}9001 passed`)

    const gateCalls = npmCalls(run.calls, 'run')
    expect(gateCalls.map((call) => call.args[1])).toEqual(EXPECTED_GATES)
    expect(gateCalls.map((call) => call.stable)).toEqual(EXPECTED_GATES.map(() => previous))

    const sent = dispatches(run.calls)
    expect(sent.map((call) => field(call, 'mode'))).toEqual(['preflight', 'publish'])
    for (const call of sent) {
      expect(call.args.slice(2, 7)).toEqual(['release.yml', '--repo', 'justintanner/videobook', '--ref', 'stable'])
      expect(field(call, 'expect_sha')).toBe(commit)
      expect(field(call, 'expect_version')).toBe(VERSION)
      expect(call.stable).toBe(commit)
      expect(run.calls.slice(0, run.calls.indexOf(call)).some(isEnvironmentCheck)).toBe(true)
    }
    expect(ghCalls(run.calls, 'run', 'list').length).toBeGreaterThan(0)
    expect(ghCalls(run.calls, 'run', 'view').length).toBeGreaterThanOrEqual(2)
    expect(ghCalls(run.calls, 'run', 'download').map((call) => [call.args[2], argAfter(call, '--name')])).toEqual([
      ['9002', 'videobook-npm-package'],
    ])
    expect(previous).not.toBe(commit)
    expect(npmCalls(run.calls, 'publish')).toEqual([])
    const asset = releaseAsset(run.calls)
    expect(asset).toBe(join(release.repo, '.artifacts', `release-${VERSION}`, 'workflow', `videobook-${VERSION}.tgz`))
    expect(await readFile(asset ?? '', 'utf8')).toBe(RUNNER_TARBALL)
    expect(await remoteRefs(release)).toEqual({ stable: commit, main: commit, tag: commit })
  })

  it('leaves origin/stable unpushed and dispatches nothing when a box gate fails', async () => {
    const release = await fixture('first-release')
    const before = await remoteRefs(release)
    const run = await runRelease(release, { FAKE_GH_ENVIRONMENT: 'present', FAKE_OP: 'ok', FAKE_NPM_FAIL_GATE: 'test' })
    expect(run.code).toBe(1)
    expect(run.stderr).toContain('npm run test exited with 1')
    expect(npmCalls(run.calls, 'run').map((call) => call.args[1])).toEqual(['lint', 'check:dead-code', 'typecheck:test', 'test'])
    expect(dispatches(run.calls)).toEqual([])
    expect(npmCalls(run.calls, 'publish')).toEqual([])
    expect(await remoteRefs(release)).toEqual(before)
  })

  it('compares the registry integrity with the workflow artifact and stops before the tag when they differ', async () => {
    const release = await fixture('first-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const before = await remoteRefs(release)
    const run = await runRelease(release, { FAKE_GH_ENVIRONMENT: 'present', FAKE_OP: 'ok', FAKE_GH_REGISTRY: 'sha512-someone-else' })
    expect(run.code).toBe(1)
    expect(run.stderr).toContain(`The registry has videobook@${VERSION} with integrity sha512-someone-else, not the tested ${integrityOf(RUNNER_TARBALL)}.`)
    expect(integrityOf(RUNNER_TARBALL)).not.toBe(integrityOf(BOX_TARBALL))
    expect(npmCalls(run.calls, 'install')).toEqual([])
    expect(releaseAsset(run.calls)).toBeNull()
    expect(await remoteRefs(release)).toEqual({ stable: commit, main: before.main, tag: null })
  })

  it('falls back to the npm token after stable is pushed when a completed preflight finds no npm trusted publisher', async () => {
    const release = await fixture('first-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const run = await runRelease(release, { FAKE_GH_ENVIRONMENT: 'present', FAKE_OP: 'ok', FAKE_GH_PREFLIGHT: 'failure' })
    expect(run).toMatchObject({ code: 0, notes: NOTES, leftovers: [] })
    expect(run.stdout).toContain(`publish path: npm token, because the preflight run ${RUN_URL}9001 ended failure at the step "Require an npm trusted publisher"`)
    expect(dispatches(run.calls).map((call) => field(call, 'mode'))).toEqual(['preflight'])
    const tested = join(release.repo, '.artifacts', `release-${VERSION}`, `videobook-${VERSION}.tgz`)
    const publishes = npmCalls(run.calls, 'publish')
    expect(publishes.map((call) => [call.args[1], call.stable])).toEqual([[tested, commit]])
    expect(argAfter(publishes[0], '--userconfig')).toMatch(/videobook-release-npm-/)
    expect(releaseAsset(run.calls)).toBe(tested)
    expect(await readFile(tested, 'utf8')).toBe(BOX_TARBALL)
    expect(await remoteRefs(release)).toEqual({ stable: commit, main: commit, tag: commit })
  })

  it('dispatches nothing and publishes with the token as before when the npm-publish environment returns HTTP 404', async () => {
    const release = await fixture('first-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const previous = (await remoteRefs(release)).stable
    const run = await runRelease(release, { FAKE_OP: 'ok' })
    expect(run).toMatchObject({ code: 0, notes: NOTES, leftovers: [] })
    expect(run.stdout).toContain('publish path: npm token, because the GitHub environment npm-publish does not exist, so nothing is dispatched')
    expect(run.calls.filter(isEnvironmentCheck)).toHaveLength(1)
    expect(dispatches(run.calls)).toEqual([])
    expect(npmCalls(run.calls, 'run').map((call) => call.args[1])).toEqual(EXPECTED_GATES)
    expect(npmCalls(run.calls, 'publish').map((call) => call.stable)).toEqual([previous])
    expect(await remoteRefs(release)).toEqual({ stable: commit, main: commit, tag: commit })
  })

  it('checks the token before the gates while release.yml is not on stable yet', async () => {
    const release = await fixture('first-release')
    const before = await remoteRefs(release)
    const run = await runRelease(release, { FAKE_GH_ENVIRONMENT: 'present' })
    expect(run.code).toBe(1)
    expect(run.stderr).toContain('Sign in to the 1Password CLI')
    expect(npmCalls(run.calls, 'run')).toEqual([])
    expect(dispatches(run.calls)).toEqual([])
    expect(await remoteRefs(release)).toEqual(before)
  })

  it('publishes through the workflow without the token once release.yml is on stable', async () => {
    const release = await fixture('later-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const run = await runRelease(release, { FAKE_GH_ENVIRONMENT: 'present' })
    expect(run).toMatchObject({ code: 0, notes: NOTES, leftovers: [] })
    expect(run.stdout).toContain('the npm token fallback is unavailable, so the release depends on the Release workflow')
    expect(run.stdout).toContain(`publish path: Release workflow, because the preflight run ${RUN_URL}9001 passed`)
    expect(npmCalls(run.calls, 'publish')).toEqual([])
    expect(await remoteRefs(release)).toEqual({ stable: commit, main: commit, tag: commit })
  })

  it('fails cleanly when preflight fails on a later release without a 1Password token', async () => {
    const release = await fixture('later-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const before = await remoteRefs(release)
    const run = await runRelease(release, { FAKE_GH_ENVIRONMENT: 'present', FAKE_GH_PREFLIGHT: 'failure' })
    expect(run.code).toBe(1)
    expect(run.stdout).toContain('the npm token fallback is unavailable')
    expect(run.stderr).toContain('Sign in to the 1Password CLI')
    expect(npmCalls(run.calls, 'publish')).toEqual([])
    expect(await remoteRefs(release)).toEqual({ stable: commit, main: before.main, tag: null })
  })

  it('does not upload a version that npm shows by the time stable is pushed', async () => {
    const release = await fixture('first-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const run = await runRelease(release, { FAKE_GH_ENVIRONMENT: 'present', FAKE_OP: 'ok', FAKE_NPM_PUBLISHED_ELSEWHERE: 'sha512-elsewhere' })
    expect(run.code).toBe(1)
    expect(run.stderr).toContain(`npm already shows videobook@${VERSION} (sha512-elsewhere), so it is not uploaded again. origin/stable is at ${commit}`)
    expect(dispatches(run.calls).map((call) => field(call, 'mode'))).toEqual(['preflight'])
    expect(npmCalls(run.calls, 'publish')).toEqual([])
  })

  it('recovers a failed publish run by dispatching the same commit again without the gates', async () => {
    const release = await fixture('first-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const before = await remoteRefs(release)
    const failed = await runRelease(release, { FAKE_GH_ENVIRONMENT: 'present', FAKE_OP: 'ok', FAKE_GH_PUBLISH: 'failure' })
    expect(failed.code).toBe(1)
    expect(failed.stderr).toContain(`the publish run ${RUN_URL}9002 ended failure at the step "Pack, install globally, and smoke-test the CLI under npm 12"`)
    expect(failed.stderr).toContain(`origin/stable is at ${commit}, and after stable is pushed a release only goes forward.`)
    expect(failed.stderr).toContain('do not upload again and do not dispatch again: the version is held or staged; stop and mail the mayor.')
    expect(npmCalls(failed.calls, 'publish')).toEqual([])
    expect(await remoteRefs(release)).toEqual({ stable: commit, main: before.main, tag: null })

    const resumed = await runRelease(release, { FAKE_GH_ENVIRONMENT: 'present', FAKE_OP: 'ok' })
    expect(resumed).toMatchObject({ code: 0, notes: NOTES, leftovers: [] })
    expect(resumed.stdout).toContain(`origin/stable already holds the gated release commit ${commit}; resuming without the gates`)
    expect(npmCalls(resumed.calls, 'run')).toEqual([])
    expect(dispatches(resumed.calls).map((call) => [field(call, 'mode'), field(call, 'expect_sha'), field(call, 'expect_version'), call.stable]))
      .toEqual([['preflight', commit, VERSION, commit], ['publish', commit, VERSION, commit]])
    expect(await readFile(releaseAsset(resumed.calls) ?? '', 'utf8')).toBe(RUNNER_TARBALL)
    expect(await remoteRefs(release)).toEqual({ stable: commit, main: commit, tag: commit })
  })

  it('finishes a workflow-published release from the run artifact when the clone lost its copy', async () => {
    const release = await fixture('first-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const stopped = await runRelease(release, { FAKE_GH_ENVIRONMENT: 'present', FAKE_OP: 'ok', FAKE_NPM_INSTALL: 'fail' })
    expect(stopped.code).toBe(1)
    await rm(join(release.repo, '.artifacts', `release-${VERSION}`, 'workflow'), { recursive: true, force: true })

    const finished = await runRelease(release, { FAKE_GH_ENVIRONMENT: 'present', FAKE_OP: 'ok' })
    expect(finished).toMatchObject({ code: 0, notes: NOTES, leftovers: [] })
    expect(finished.stdout).toContain(`videobook@${VERSION} is already on npm (${integrityOf(RUNNER_TARBALL)}); finishing the release`)
    expect(dispatches(finished.calls)).toEqual([])
    expect(ghCalls(finished.calls, 'run', 'download').map((call) => call.args[2])).toEqual(['9002'])
    expect(await readFile(releaseAsset(finished.calls) ?? '', 'utf8')).toBe(RUNNER_TARBALL)
    expect(await remoteRefs(release)).toEqual({ stable: commit, main: commit, tag: commit })
  })
})

describe('MUST-FIX 1: no spurious token fallback and no double publish', () => {
  it('retries transient environment check errors and stops without publishing by any path when they persist', async () => {
    const transient = await fixture('first-release')
    const recovered = await runRelease(transient, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_GH_ENV_FAILURES: '502:2',
    })
    expect(recovered).toMatchObject({ code: 0, notes: NOTES })
    expect(recovered.calls.filter(isEnvironmentCheck).length).toBeGreaterThanOrEqual(3)
    expect(npmCalls(recovered.calls, 'publish')).toEqual([])

    const persistent = await fixture('first-release')
    const before = await remoteRefs(persistent)
    const stopped = await runRelease(persistent, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_GH_ENV_FAILURES: '502:99',
      VIDEOBOOK_RELEASE_RETRY_ATTEMPTS: '3',
    })
    expect(stopped.code).toBe(1)
    expect(stopped.stderr).toContain('GitHub environment npm-publish check failed after 3 attempts')
    expect(stopped.calls.filter(isEnvironmentCheck)).toHaveLength(3)
    expect(dispatches(stopped.calls)).toEqual([])
    expect(npmCalls(stopped.calls, 'publish')).toEqual([])
    expect(await remoteRefs(persistent)).toEqual(before)
  })

  it('stops without falling back to the npm token when preflight dispatch fails, run id times out, wait times out, or gh run view errors', async () => {
    const dispatchError = await fixture('first-release')
    const dispatchRun = await runRelease(dispatchError, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_GH_DISPATCH_FAIL: 'preflight',
    })
    expect(dispatchRun.code).toBe(1)
    expect(dispatchRun.stderr).toContain('gh workflow run')
    expect(npmCalls(dispatchRun.calls, 'publish')).toEqual([])

    const missingRunId = await fixture('first-release')
    const missingIdRun = await runRelease(missingRunId, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_GH_PREFLIGHT_LIST_DELAY_POLLS: '99',
      VIDEOBOOK_RELEASE_DISPATCH_POLLS: '3',
    })
    expect(missingIdRun.code).toBe(1)
    expect(missingIdRun.stderr).toContain('GitHub listed no new release.yml run')
    expect(npmCalls(missingIdRun.calls, 'publish')).toEqual([])

    const waitTimeout = await fixture('first-release')
    const timeoutRun = await runRelease(waitTimeout, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_GH_PREFLIGHT_NEVER_COMPLETES: '1',
      VIDEOBOOK_RELEASE_PREFLIGHT_POLLS: '3',
    })
    expect(timeoutRun.code).toBe(1)
    expect(timeoutRun.stderr).toContain(`The preflight run ${RUN_URL}9001 did not finish within 20 minutes.`)
    expect(npmCalls(timeoutRun.calls, 'publish')).toEqual([])

    const viewError = await fixture('first-release')
    const viewErrRun = await runRelease(viewError, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_GH_RUN_VIEW_FAILURES: '502:99',
      VIDEOBOOK_RELEASE_RETRY_ATTEMPTS: '3',
    })
    expect(viewErrRun.code).toBe(1)
    expect(viewErrRun.stderr).toContain('GitHub run 9001 status check failed after 3 attempts')
    expect(ghCalls(viewErrRun.calls, 'run', 'view')).toHaveLength(3)
    expect(npmCalls(viewErrRun.calls, 'publish')).toEqual([])
  })

  it('stops without falling back to the npm token when preflight is cancelled or fails before the trusted publisher step', async () => {
    const cancelled = await fixture('first-release')
    const cancelledRun = await runRelease(cancelled, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_GH_PREFLIGHT: 'cancelled',
    })
    expect(cancelledRun.code).toBe(1)
    expect(cancelledRun.stderr).toContain('stopped without falling back to the npm token')
    expect(npmCalls(cancelledRun.calls, 'publish')).toEqual([])

    const infraFailure = await fixture('first-release')
    const infraRun = await runRelease(infraFailure, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_GH_PREFLIGHT: 'failure',
      FAKE_GH_PREFLIGHT_FAILED_STEP: 'Check out repository',
    })
    expect(infraRun.code).toBe(1)
    expect(infraRun.stderr).toContain('stopped without falling back to the npm token')
    expect(infraRun.stderr).toContain('Check out repository')
    expect(npmCalls(infraRun.calls, 'publish')).toEqual([])

    const transientOidc = await fixture('first-release')
    const transientCommit = await gitOutput(transientOidc.repo, 'rev-parse', 'HEAD')
    const transientBefore = await remoteRefs(transientOidc)
    const transientRun = await runRelease(transientOidc, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_GH_PREFLIGHT: 'failure',
      FAKE_GH_PREFLIGHT_FAILED_STEP: 'Verify registry package and OIDC token exchange',
    })
    expect(transientRun.code).toBe(1)
    expect(transientRun.stderr).toContain(`The release stopped without falling back to the npm token: the preflight run ${RUN_URL}9001 ended failure at the step "Verify registry package and OIDC token exchange".`)
    expect(transientRun.stderr).toContain(`rerun npm run release -- ${VERSION} --push to resume without the gates`)
    expect(transientRun.stdout).not.toContain('publish path: npm token')
    expect(dispatches(transientRun.calls).map((call) => field(call, 'mode'))).toEqual(['preflight'])
    expect(npmCalls(transientRun.calls, 'publish')).toEqual([])
    expect(await readdir(join(transientOidc.repo, '.artifacts', `release-${VERSION}`))).not.toContain('token-published')
    expect(await remoteRefs(transientOidc)).toEqual({ stable: transientCommit, main: transientBefore.main, tag: null })
  })

  it('enforces the second environmentExists guard before dispatch if npm-publish disappears with HTTP 404', async () => {
    const release = await fixture('first-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const run = await runRelease(release, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_GH_ENV_MISSING_ON_CALL: '2',
    })
    expect(run).toMatchObject({ code: 0, notes: NOTES })
    expect(run.calls.filter(isEnvironmentCheck)).toHaveLength(2)
    expect(dispatches(run.calls)).toEqual([])
    expect(run.stdout).toContain('publish path: npm token, because the GitHub environment npm-publish does not exist, so nothing was dispatched')
    expect(npmCalls(run.calls, 'publish')).toHaveLength(1)
    expect(await remoteRefs(release)).toEqual({ stable: commit, main: commit, tag: commit })
  })

  it.each(['queued', 'waiting', 'in_progress'] as const)(
    'stops without dispatching or token-publishing when a release.yml run for the commit is %s',
    async (status) => {
      const workflowCase = await fixture('first-release')
      const commit = await gitOutput(workflowCase.repo, 'rev-parse', 'HEAD')
      await writeFile(
        join(workflowCase.root, 'state', 'runs.json'),
        JSON.stringify([{ id: 9101, mode: 'publish', displayTitle: 'Release (publish)', sha: commit, version: VERSION, status, conclusion: null }]),
      )
      const wfRun = await runRelease(workflowCase, { FAKE_GH_ENVIRONMENT: 'present', FAKE_OP: 'ok' })
      expect(wfRun.code).toBe(1)
      expect(wfRun.stderr).toContain(`A Release workflow run is already ${status} for ${commit}: ${RUN_URL}9101`)
      expect(dispatches(wfRun.calls)).toEqual([])
      expect(npmCalls(wfRun.calls, 'publish')).toEqual([])

      const tokenCase = await fixture('first-release')
      const tokenCommit = await gitOutput(tokenCase.repo, 'rev-parse', 'HEAD')
      await writeFile(
        join(tokenCase.root, 'state', 'runs.json'),
        JSON.stringify([{ id: 9102, mode: 'publish', displayTitle: 'Release (publish)', sha: tokenCommit, version: VERSION, status, conclusion: null }]),
      )
      const tokenRun = await runRelease(tokenCase, { FAKE_OP: 'ok' }, [VERSION])
      expect(tokenRun.code).toBe(1)
      expect(tokenRun.stderr).toContain(`A Release workflow run is already ${status} for ${tokenCommit}: ${RUN_URL}9102`)
      expect(dispatches(tokenRun.calls)).toEqual([])
      expect(npmCalls(tokenRun.calls, 'publish')).toEqual([])
    },
  )
})

describe('MUST-FIX 3: slow or held versions never get a second upload', () => {
  it('polls the registry for 30 minutes and reports held/staged guidance with exact rerun flags on timeout', async () => {
    const releaseSource = await readFile('scripts/release.mjs', 'utf8')
    expect(releaseSource).toContain('const REGISTRY_WAIT_MINUTES = 30')
    const formulaSource = await readFile('.beads/formulas/mol-videobook-release.formula.toml', 'utf8')
    expect(formulaSource).toContain('do not upload again')
    expect(formulaSource).toContain('do not dispatch again')
    expect(formulaSource).toContain('held or staged')

    const delayed = await fixture('first-release')
    const delayedRun = await runRelease(delayed, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_NPM_REGISTRY_E404_POLLS: '3',
    })
    expect(delayedRun).toMatchObject({ code: 0, notes: NOTES })
    expect(npmCalls(delayedRun.calls, 'view').length).toBeGreaterThanOrEqual(6)

    const timedOutPush = await fixture('first-release')
    const pushTimeout = await runRelease(timedOutPush, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_GH_SKIP_REGISTRY: '1',
      VIDEOBOOK_RELEASE_REGISTRY_POLLS: '3',
    })
    expect(pushTimeout.code).toBe(1)
    expect(pushTimeout.stderr).toContain(`videobook@${VERSION} did not appear on the registry within 30 minutes.`)
    expect(pushTimeout.stderr).toContain('Do not upload again and do not dispatch again')
    expect(pushTimeout.stderr).toContain('held or staged')
    expect(pushTimeout.stderr).toContain('mail the mayor')
    expect(pushTimeout.stderr).toContain(`npm run release -- ${VERSION} --push`)

    const timedOutNoPush = await fixture('first-release')
    const noPushTimeout = await runRelease(
      timedOutNoPush,
      {
        FAKE_OP: 'ok',
        FAKE_NPM_PUBLISH_SKIP_REGISTRY: '1',
        VIDEOBOOK_RELEASE_REGISTRY_POLLS: '3',
      },
      [VERSION],
    )
    expect(noPushTimeout.code).toBe(1)
    expect(noPushTimeout.stderr).toContain('within 30 minutes.')
    expect(noPushTimeout.stderr).toContain(`finish with: npm run release -- ${VERSION}`)
    expect(noPushTimeout.stderr).not.toContain(`npm run release -- ${VERSION} --push`)
  })

  it('skips all publish paths and only waits for the registry on rerun when a downloaded workflow artifact exists', async () => {
    const release = await fixture('first-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const first = await runRelease(release, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_GH_SKIP_REGISTRY: '1',
      VIDEOBOOK_RELEASE_REGISTRY_POLLS: '2',
    })
    expect(first.code).toBe(1)
    expect(first.stderr).toContain('within 30 minutes.')

    await writeFile(join(release.root, 'state', 'registry'), integrityOf(RUNNER_TARBALL))
    const rerunNoPush = await runRelease(
      release,
      { FAKE_OP: 'ok', FAKE_NPM_REGISTRY_E404_POLLS: '2' },
      [VERSION],
    )
    expect(rerunNoPush.code).toBe(0)
    expect(rerunNoPush.stdout).toContain('found downloaded workflow artifact')
    expect(dispatches(rerunNoPush.calls)).toEqual([])
    expect(npmCalls(rerunNoPush.calls, 'publish')).toEqual([])
    expect(npmCalls(rerunNoPush.calls, 'run')).toEqual([])

    const releaseWithPush = await fixture('first-release')
    const commit2 = await gitOutput(releaseWithPush.repo, 'rev-parse', 'HEAD')
    const first2 = await runRelease(releaseWithPush, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_GH_SKIP_REGISTRY: '1',
      VIDEOBOOK_RELEASE_REGISTRY_POLLS: '2',
    })
    expect(first2.code).toBe(1)

    await writeFile(join(releaseWithPush.root, 'state', 'registry'), integrityOf(RUNNER_TARBALL))
    const rerunPush = await runRelease(releaseWithPush, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_NPM_REGISTRY_E404_POLLS: '2',
    })
    expect(rerunPush).toMatchObject({ code: 0, notes: NOTES })
    expect(dispatches(rerunPush.calls)).toEqual([])
    expect(npmCalls(rerunPush.calls, 'publish')).toEqual([])
    expect(await readFile(releaseAsset(rerunPush.calls) ?? '', 'utf8')).toBe(RUNNER_TARBALL)
    expect(await remoteRefs(releaseWithPush)).toEqual({ stable: commit2, main: commit2, tag: commit2 })
    expect(commit).toBeTruthy()
  })

  it('skips all publish paths, downloads the artifact, and waits for the registry when a completed publish run exists for the commit', async () => {
    const release = await fixture('first-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const first = await runRelease(release, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_GH_SKIP_REGISTRY: '1',
      FAKE_GH_DOWNLOAD_FAILURES: '503:99',
      VIDEOBOOK_RELEASE_RETRY_ATTEMPTS: '2',
    })
    expect(first.code).toBe(1)
    expect(first.stderr).toContain('GitHub artifact download for run 9002 failed')

    await writeFile(join(release.root, 'state', 'registry'), integrityOf(RUNNER_TARBALL))
    const rerun = await runRelease(release, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_NPM_REGISTRY_E404_POLLS: '2',
    })
    expect(rerun).toMatchObject({ code: 0, notes: NOTES })
    expect(rerun.stdout).toContain(`found completed publish run ${RUN_URL}9002 for ${commit}; skipping publish and waiting for the registry`)
    expect(dispatches(rerun.calls)).toEqual([])
    expect(npmCalls(rerun.calls, 'publish')).toEqual([])
    expect(npmCalls(rerun.calls, 'run')).toEqual([])
    expect(ghCalls(rerun.calls, 'run', 'download').map((call) => call.args[2])).toEqual(['9002'])
    expect(await readFile(releaseAsset(rerun.calls) ?? '', 'utf8')).toBe(RUNNER_TARBALL)
    expect(await remoteRefs(release)).toEqual({ stable: commit, main: commit, tag: commit })
  })
})

describe('SHOULD-FIX 5: only E404 from npm view means not published', () => {
  it('retries transient npm view errors and stops without publishing on persistent non-E404 errors', async () => {
    const transient = await publishedRepository()
    const recovered = await runRelease(transient, { FAKE_NPM_VIEW_FAILURES: '503:2' })
    expect(recovered).toMatchObject({ code: 0, notes: NOTES })
    expect(npmCalls(recovered.calls, 'view')).toHaveLength(3)
    expect(npmCalls(recovered.calls, 'publish')).toEqual([])

    const persistent503 = await publishedRepository()
    const failed503 = await runRelease(persistent503, {
      FAKE_OP: 'ok',
      FAKE_NPM_VIEW_FAILURES: '503:99',
      VIDEOBOOK_RELEASE_RETRY_ATTEMPTS: '3',
    })
    expect(failed503.code).toBe(1)
    expect(failed503.stderr).toContain(`npm view videobook@${VERSION} failed after 3 attempts`)
    expect(npmCalls(failed503.calls, 'view')).toHaveLength(3)
    expect(npmCalls(failed503.calls, 'publish')).toEqual([])
    expect(dispatches(failed503.calls)).toEqual([])

    const bareError = await publishedRepository()
    const failedBare = await runRelease(bareError, {
      FAKE_OP: 'ok',
      FAKE_NPM_VIEW_FAILURES: 'bare:99',
      VIDEOBOOK_RELEASE_RETRY_ATTEMPTS: '2',
    })
    expect(failedBare.code).toBe(1)
    expect(failedBare.stderr).toContain(`npm view videobook@${VERSION} failed after 2 attempts`)
    expect(npmCalls(failedBare.calls, 'publish')).toEqual([])
  })
})

describe('SHOULD-FIX 6: polling loops, artifact download retries, dry-run, and non-push releases', () => {
  it('exercises dispatchedRunId polling, waitForRun queued/waiting/in_progress loops, and transient gh read retries', async () => {
    const release = await fixture('first-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const run = await runRelease(release, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_GH_PREFLIGHT_LIST_DELAY_POLLS: '2',
      FAKE_GH_PUBLISH_LIST_DELAY_POLLS: '2',
      FAKE_GH_PREFLIGHT_STATES: 'queued,in_progress',
      FAKE_GH_PUBLISH_STATES: 'queued,waiting,in_progress',
      FAKE_GH_RUN_LIST_FAILURES: '502:1',
      FAKE_GH_RUN_VIEW_FAILURES: '502:1',
      FAKE_GH_DOWNLOAD_FAILURES: '503:1',
    })
    expect(run).toMatchObject({ code: 0, notes: NOTES, leftovers: [] })
    expect(ghCalls(run.calls, 'run', 'list').length).toBeGreaterThanOrEqual(8)
    expect(ghCalls(run.calls, 'run', 'view').length).toBeGreaterThanOrEqual(8)
    expect(ghCalls(run.calls, 'run', 'download')).toHaveLength(2)
    expect(await remoteRefs(release)).toEqual({ stable: commit, main: commit, tag: commit })
  })

  it('stops cleanly without tagging or pushing when artifact download fails persistently', async () => {
    const release = await fixture('first-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const before = await remoteRefs(release)
    const run = await runRelease(release, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_GH_DOWNLOAD_FAILURES: '503:99',
      VIDEOBOOK_RELEASE_RETRY_ATTEMPTS: '2',
    })
    expect(run.code).toBe(1)
    expect(run.stderr).toContain('GitHub artifact download for run 9002 failed after 2 attempts')
    expect(ghCalls(run.calls, 'run', 'download')).toHaveLength(2)
    expect(npmCalls(run.calls, 'install')).toEqual([])
    expect(releaseAsset(run.calls)).toBeNull()
    expect(await remoteRefs(release)).toEqual({ stable: commit, main: before.main, tag: null })
  })

  it('supports --dry-run and non---push local releases without dispatching the workflow', async () => {
    const dry = await fixture('first-release')
    const dryBefore = await remoteRefs(dry)
    const dryRun = await runRelease(dry, { FAKE_GH_ENVIRONMENT: 'present', FAKE_OP: 'ok' }, [VERSION, '--dry-run'])
    expect(dryRun.code).toBe(0)
    expect(dryRun.stdout).toContain('dry run complete:')
    expect(npmCalls(dryRun.calls, 'run').map((call) => call.args[1])).toEqual(EXPECTED_GATES)
    expect(npmCalls(dryRun.calls, 'publish').map((call) => call.args.includes('--dry-run'))).toEqual([true])
    expect(dispatches(dryRun.calls)).toEqual([])
    expect(await remoteRefs(dry)).toEqual(dryBefore)

    const local = await fixture('first-release')
    const localCommit = await gitOutput(local.repo, 'rev-parse', 'HEAD')
    const localBefore = await remoteRefs(local)
    const localRun = await runRelease(local, { FAKE_GH_ENVIRONMENT: 'present', FAKE_OP: 'ok' }, [VERSION])
    expect(localRun.code).toBe(0)
    expect(localRun.stdout).toContain('publish path: npm token, because --push was not given')
    expect(localRun.stdout).toContain(`to publish the tag and GitHub release: npm run release -- ${VERSION} --push`)
    expect(dispatches(localRun.calls)).toEqual([])
    expect(npmCalls(localRun.calls, 'publish')).toHaveLength(1)
    expect(releaseAsset(localRun.calls)).toBeNull()
    expect(await remoteRefs(local)).toEqual(localBefore)
    expect(await gitOutput(local.repo, 'rev-parse', 'stable')).toBe(localCommit)
    expect(await gitOutput(local.repo, 'rev-parse', `v${VERSION}^{commit}`)).toBe(localCommit)
  })
})

describe('SF-1: token publish record and post-upload registry wait', () => {
  it('keeps polling past post-upload npm view 503 errors to the 30-minute deadline, records token-published before publish, and publishes only once across reruns (scratch case C)', async () => {
    const release = await fixture('first-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const first = await runRelease(release, {
      FAKE_OP: 'ok',
      FAKE_NPM_PUBLISH_SKIP_REGISTRY: '1',
      FAKE_NPM_POST_PUBLISH_VIEW_FAILURES: '503:5',
      VIDEOBOOK_RELEASE_RETRY_ATTEMPTS: '3',
      VIDEOBOOK_RELEASE_REGISTRY_POLLS: '7',
    })
    expect(first.code).toBe(1)
    expect(first.stderr).toContain(`videobook@${VERSION} did not appear on the registry within 30 minutes.`)
    expect(first.stderr).toContain('Do not upload again and do not dispatch again')
    expect(first.stderr).toContain('held or staged')
    expect(first.stderr).toContain('mail the mayor')
    expect(first.stderr).not.toContain('failed after 3 attempts')
    expect(npmCalls(first.calls, 'publish')).toHaveLength(1)
    expect(npmCalls(first.calls, 'view')).toHaveLength(8)

    const expectedIntegrity = integrityOf(BOX_TARBALL)
    const markerBeforePublish = await readFile(join(release.root, 'state', 'token-marker-before-publish'), 'utf8')
    expect(markerBeforePublish).toBe(expectedIntegrity)
    const markerPath = join(release.repo, '.artifacts', `release-${VERSION}`, 'token-published')
    expect((await readFile(markerPath, 'utf8')).trim()).toBe(expectedIntegrity)

    const rerunStillHidden = await runRelease(release, {
      FAKE_OP: 'ok',
      VIDEOBOOK_RELEASE_REGISTRY_POLLS: '3',
    })
    expect(rerunStillHidden.code).toBe(1)
    expect(rerunStillHidden.stdout).toContain(`found recorded token publish ${markerPath}; skipping publish and waiting for the registry`)
    expect(rerunStillHidden.stderr).toContain(`videobook@${VERSION} did not appear on the registry within 30 minutes.`)
    expect(npmCalls(rerunStillHidden.calls, 'run')).toEqual([])
    expect(npmCalls(rerunStillHidden.calls, 'publish')).toEqual([])
    expect(dispatches(rerunStillHidden.calls)).toEqual([])

    const allPublishesAfterSecond = npmCalls(await recordedCalls(release.root), 'publish')
    expect(allPublishesAfterSecond).toHaveLength(1)

    await rm(join(release.root, 'state', 'count-npm-post-view-fail'), { force: true })
    await writeFile(join(release.root, 'state', 'registry'), expectedIntegrity)
    const rerunFinish = await runRelease(release, {
      FAKE_OP: 'ok',
      FAKE_NPM_POST_PUBLISH_VIEW_FAILURES: '503:2',
      FAKE_NPM_REGISTRY_E404_POLLS: '1',
      VIDEOBOOK_RELEASE_REGISTRY_POLLS: '5',
    })
    expect(rerunFinish).toMatchObject({ code: 0, notes: NOTES, leftovers: [] })
    expect(rerunFinish.stdout).toContain(`found recorded token publish ${markerPath}; skipping publish and waiting for the registry`)
    expect(npmCalls(rerunFinish.calls, 'run')).toEqual([])
    expect(npmCalls(rerunFinish.calls, 'publish')).toEqual([])
    expect(dispatches(rerunFinish.calls)).toEqual([])
    expect(releaseAsset(rerunFinish.calls)).toBe(join(release.repo, '.artifacts', `release-${VERSION}`, `videobook-${VERSION}.tgz`))
    expect(await remoteRefs(release)).toEqual({ stable: commit, main: commit, tag: commit })
    expect(npmCalls(await recordedCalls(release.root), 'publish')).toHaveLength(1)
  })

  it('recovers from transient post-upload npm view 503 errors on the first run and does not write token-published before credential verification', async () => {
    const recovered = await fixture('first-release')
    const commit = await gitOutput(recovered.repo, 'rev-parse', 'HEAD')
    const run = await runRelease(recovered, {
      FAKE_OP: 'ok',
      FAKE_NPM_POST_PUBLISH_VIEW_FAILURES: '503:5',
      VIDEOBOOK_RELEASE_RETRY_ATTEMPTS: '2',
      VIDEOBOOK_RELEASE_REGISTRY_POLLS: '7',
    })
    expect(run).toMatchObject({ code: 0, notes: NOTES, leftovers: [] })
    expect(npmCalls(run.calls, 'publish')).toHaveLength(1)
    expect(npmCalls(run.calls, 'view')).toHaveLength(7)
    expect(await remoteRefs(recovered)).toEqual({ stable: commit, main: commit, tag: commit })

    const noToken = await fixture('later-release')
    const noTokenRun = await runRelease(noToken, { FAKE_GH_ENVIRONMENT: 'present', FAKE_GH_PREFLIGHT: 'failure' })
    expect(noTokenRun.code).toBe(1)
    expect(noTokenRun.stderr).toContain('Sign in to the 1Password CLI')
    const noTokenFiles = await readdir(join(noToken.repo, '.artifacts', `release-${VERSION}`))
    expect(noTokenFiles).not.toContain('token-published')

    const failedPublish = await fixture('first-release')
    const failedCommit = await gitOutput(failedPublish.repo, 'rev-parse', 'HEAD')
    const failedRun = await runRelease(failedPublish, {
      FAKE_OP: 'ok',
      FAKE_NPM_PUBLISH_FAIL: '1',
    })
    expect(failedRun.code).toBe(1)
    expect(npmCalls(failedRun.calls, 'publish')).toHaveLength(1)
    const dryRunBlocked = await runRelease(failedPublish, { FAKE_OP: 'ok' }, [VERSION, '--dry-run'])
    expect(dryRunBlocked.code).toBe(1)
    expect(dryRunBlocked.stderr).toContain('already has a recorded publish')
    await writeFile(join(failedPublish.root, 'state', 'registry'), integrityOf(BOX_TARBALL))
    const recoveredAfterPublishFail = await runRelease(failedPublish, { FAKE_OP: 'ok' })
    expect(recoveredAfterPublishFail).toMatchObject({ code: 0, notes: NOTES, leftovers: [] })
    expect(npmCalls(recoveredAfterPublishFail.calls, 'publish')).toEqual([])
    expect(npmCalls(recoveredAfterPublishFail.calls, 'run')).toEqual([])
    expect(await remoteRefs(failedPublish)).toEqual({ stable: failedCommit, main: failedCommit, tag: failedCommit })
  })
})

describe('SF-3: completed publish runs that reached the publish step never re-dispatch or token-publish', () => {
  it('waits for the registry without re-dispatching or token-publishing after a publish run fails at the publish step (scratch case A)', async () => {
    const release = await fixture('first-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const first = await runRelease(release, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_GH_PUBLISH: 'failure',
      FAKE_GH_PUBLISH_FAILED_STEP: 'Publish package tarball via npm trusted publishing',
      FAKE_GH_SKIP_REGISTRY: '1',
    })
    expect(first.code).toBe(1)
    expect(first.stderr).toContain('ended failure at the step "Publish package tarball via npm trusted publishing"')
    expect(dispatches(first.calls).map((call) => field(call, 'mode'))).toEqual(['preflight', 'publish'])

    const rerunWaiting = await runRelease(release, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      VIDEOBOOK_RELEASE_REGISTRY_POLLS: '3',
    })
    expect(rerunWaiting.code).toBe(1)
    expect(rerunWaiting.stdout).toContain(`found completed publish run ${RUN_URL}9002 (failure) for ${commit} that reached the publish step`)
    expect(rerunWaiting.stderr).toContain(`videobook@${VERSION} did not appear on the registry within 30 minutes.`)
    expect(rerunWaiting.stderr).toContain('Do not upload again and do not dispatch again')
    expect(rerunWaiting.stderr).toContain('held or staged')
    expect(dispatches(rerunWaiting.calls)).toEqual([])
    expect(npmCalls(rerunWaiting.calls, 'publish')).toEqual([])
    expect(npmCalls(rerunWaiting.calls, 'run')).toEqual([])

    await writeFile(join(release.root, 'state', 'registry'), integrityOf(RUNNER_TARBALL))
    const rerunFinish = await runRelease(release, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
    })
    expect(rerunFinish).toMatchObject({ code: 0, notes: NOTES, leftovers: [] })
    expect(dispatches(rerunFinish.calls)).toEqual([])
    expect(npmCalls(rerunFinish.calls, 'publish')).toEqual([])
    expect(npmCalls(rerunFinish.calls, 'run')).toEqual([])
    expect(await readFile(releaseAsset(rerunFinish.calls) ?? '', 'utf8')).toBe(RUNNER_TARBALL)
    expect(await remoteRefs(release)).toEqual({ stable: commit, main: commit, tag: commit })
  })

  it('waits for the registry without re-dispatching or token-publishing when the publish step succeeded and a post-job step failed (scratch case B)', async () => {
    const release = await fixture('first-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const postJobFailureSteps = JSON.stringify([
      { name: 'Upload tested package artifact', conclusion: 'success' },
      { name: 'Publish package tarball via npm trusted publishing', conclusion: 'success' },
      { name: 'Post Check out repository', conclusion: 'failure' },
    ])
    const first = await runRelease(release, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_GH_PUBLISH: 'failure',
      FAKE_GH_PUBLISH_STEPS: postJobFailureSteps,
      FAKE_GH_SKIP_REGISTRY: '1',
    })
    expect(first.code).toBe(1)
    expect(first.stderr).toContain('ended failure at the step "Post Check out repository"')

    const rerunWaiting = await runRelease(release, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      VIDEOBOOK_RELEASE_REGISTRY_POLLS: '3',
    })
    expect(rerunWaiting.code).toBe(1)
    expect(rerunWaiting.stdout).toContain(`found completed publish run ${RUN_URL}9002 (failure) for ${commit} that reached the publish step`)
    expect(rerunWaiting.stderr).toContain(`videobook@${VERSION} did not appear on the registry within 30 minutes.`)
    expect(dispatches(rerunWaiting.calls)).toEqual([])
    expect(npmCalls(rerunWaiting.calls, 'publish')).toEqual([])
    expect(npmCalls(rerunWaiting.calls, 'run')).toEqual([])

    await writeFile(join(release.root, 'state', 'registry'), integrityOf(RUNNER_TARBALL))
    const rerunFinish = await runRelease(release, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
    })
    expect(rerunFinish).toMatchObject({ code: 0, notes: NOTES, leftovers: [] })
    expect(dispatches(rerunFinish.calls)).toEqual([])
    expect(npmCalls(rerunFinish.calls, 'publish')).toEqual([])
    expect(await readFile(releaseAsset(rerunFinish.calls) ?? '', 'utf8')).toBe(RUNNER_TARBALL)
    expect(await remoteRefs(release)).toEqual({ stable: commit, main: commit, tag: commit })
  })

  it('treats a publish run cancelled during the publish step (conclusion cancelled or null) as may-have-published, while still retrying when the publish step was skipped', async () => {
    for (const stepConclusion of ['cancelled', null] as const) {
      const release = await fixture('first-release')
      const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
      const cancelledSteps = JSON.stringify([
        { name: 'Upload tested package artifact', conclusion: 'success' },
        { name: 'Publish package tarball via npm trusted publishing', conclusion: stepConclusion },
      ])
      const first = await runRelease(release, {
        FAKE_GH_ENVIRONMENT: 'present',
        FAKE_OP: 'ok',
        FAKE_GH_PUBLISH: 'cancelled',
        FAKE_GH_PUBLISH_STEPS: cancelledSteps,
        FAKE_GH_SKIP_REGISTRY: '1',
      })
      expect(first.code).toBe(1)
      expect(first.stderr).toContain('ended cancelled')

      const rerunWorkflow = await runRelease(release, {
        FAKE_GH_ENVIRONMENT: 'present',
        FAKE_OP: 'ok',
        VIDEOBOOK_RELEASE_REGISTRY_POLLS: '3',
      })
      expect(rerunWorkflow.code).toBe(1)
      expect(rerunWorkflow.stdout).toContain(`found completed publish run ${RUN_URL}9002 (cancelled) for ${commit} that reached the publish step`)
      expect(rerunWorkflow.stderr).toContain(`videobook@${VERSION} did not appear on the registry within 30 minutes.`)
      expect(dispatches(rerunWorkflow.calls)).toEqual([])
      expect(npmCalls(rerunWorkflow.calls, 'publish')).toEqual([])
      expect(npmCalls(rerunWorkflow.calls, 'run')).toEqual([])

      await rm(join(release.repo, '.artifacts', `release-${VERSION}`, 'workflow'), { recursive: true, force: true })
      const rerunTokenPath = await runRelease(release, {
        FAKE_OP: 'ok',
        VIDEOBOOK_RELEASE_REGISTRY_POLLS: '3',
      })
      expect(rerunTokenPath.code).toBe(1)
      expect(rerunTokenPath.stderr).toContain(`videobook@${VERSION} did not appear on the registry within 30 minutes.`)
      expect(dispatches(rerunTokenPath.calls)).toEqual([])
      expect(npmCalls(rerunTokenPath.calls, 'publish')).toEqual([])
    }

    const skippedPublish = await fixture('first-release')
    const skippedCommit = await gitOutput(skippedPublish.repo, 'rev-parse', 'HEAD')
    const prePublishCancelledSteps = JSON.stringify([
      { name: 'Pack, install globally, and smoke-test the CLI under npm 12', conclusion: 'cancelled' },
      { name: 'Upload tested package artifact', conclusion: 'skipped' },
      { name: 'Publish package tarball via npm trusted publishing', conclusion: 'skipped' },
    ])
    const firstSkipped = await runRelease(skippedPublish, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
      FAKE_GH_PUBLISH: 'cancelled',
      FAKE_GH_PUBLISH_STEPS: prePublishCancelledSteps,
    })
    expect(firstSkipped.code).toBe(1)

    const retried = await runRelease(skippedPublish, {
      FAKE_GH_ENVIRONMENT: 'present',
      FAKE_OP: 'ok',
    })
    expect(retried).toMatchObject({ code: 0, notes: NOTES, leftovers: [] })
    expect(npmCalls(retried.calls, 'run')).toEqual([])
    expect(dispatches(retried.calls).map((call) => field(call, 'mode'))).toEqual(['preflight', 'publish'])
    expect(await remoteRefs(skippedPublish)).toEqual({ stable: skippedCommit, main: skippedCommit, tag: skippedCommit })
  })

  it('refuses token publish in assertSafeToTokenPublish when a completed publish run whose publish step did not skip appears before token upload', async () => {
    const release = await fixture('first-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    await writeFile(
      join(release.root, 'state', 'runs.json'),
      JSON.stringify([
        {
          id: 9201,
          mode: 'publish',
          displayTitle: 'Release (publish)',
          sha: commit,
          version: VERSION,
          status: 'completed',
          conclusion: 'failure',
          steps: [
            { name: 'Upload tested package artifact', conclusion: 'success' },
            { name: 'Publish package tarball via npm trusted publishing', conclusion: 'failure' },
          ],
          listDelaysRemaining: 1,
        },
      ]),
    )
    const run = await runRelease(release, { FAKE_OP: 'ok' })
    expect(run.code).toBe(1)
    expect(run.stderr).toContain(`A completed publish run ${RUN_URL}9201 (failure) already reached the publish step for ${commit}; refusing to publish again with the npm token.`)
    expect(npmCalls(run.calls, 'publish')).toEqual([])
  })
})

describe('NOTE-3: test timing knobs require explicit test flag', () => {
  it('ignores stray test timing knobs unless VIDEOBOOK_RELEASE_TEST_OVERRIDES=1 is set', async () => {
    const retryCase = await publishedRepository()
    const retryRun = await runRelease(retryCase, {
      FAKE_NPM_VIEW_FAILURES: '503:1',
      VIDEOBOOK_RELEASE_TEST_OVERRIDES: undefined,
      VIDEOBOOK_RELEASE_RETRY_ATTEMPTS: '1',
      VIDEOBOOK_RELEASE_RETRY_BASE_MS: '1',
    })
    expect(retryRun).toMatchObject({ code: 0, notes: NOTES, leftovers: [] })
    expect(npmCalls(retryRun.calls, 'view')).toHaveLength(2)

    const registryCase = await fixture('first-release')
    const commit = await gitOutput(registryCase.repo, 'rev-parse', 'HEAD')
    const registryRun = await runRelease(registryCase, {
      FAKE_OP: 'ok',
      FAKE_NPM_REGISTRY_E404_POLLS: '1',
      VIDEOBOOK_RELEASE_TEST_OVERRIDES: '0',
      VIDEOBOOK_RELEASE_REGISTRY_POLLS: '1',
      VIDEOBOOK_RELEASE_REGISTRY_POLL_MS: '1',
    })
    expect(registryRun).toMatchObject({ code: 0, notes: NOTES, leftovers: [] })
    expect(npmCalls(registryRun.calls, 'view').length).toBeGreaterThanOrEqual(3)
    expect(await remoteRefs(registryCase)).toEqual({ stable: commit, main: commit, tag: commit })

    const explicitFlagCase = await fixture('first-release')
    const explicitFlagRun = await runRelease(explicitFlagCase, {
      FAKE_OP: 'ok',
      FAKE_NPM_REGISTRY_E404_POLLS: '1',
      VIDEOBOOK_RELEASE_TEST_OVERRIDES: '1',
      VIDEOBOOK_RELEASE_REGISTRY_POLLS: '1',
      VIDEOBOOK_RELEASE_REGISTRY_POLL_MS: '1',
    })
    expect(explicitFlagRun.code).toBe(1)
    expect(explicitFlagRun.stderr).toContain(`videobook@${VERSION} did not appear on the registry within 30 minutes.`)
  }, testBudget(30_000))
})
