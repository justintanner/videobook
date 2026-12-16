import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, copyFile, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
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
let suiteRoot: string

const FAKE_PRELUDE = String.raw`
const { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } = require('node:fs')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { join } = require('node:path')
const state = process.env.FAKE_STATE
const args = process.argv.slice(2)
const flag = (name) => args[args.indexOf(name) + 1]
const integrity = (path) => 'sha512-' + createHash('sha512').update(readFileSync(path)).digest('base64')
const originStable = () => {
  try {
    return execFileSync('git', ['--git-dir', process.env.FAKE_ORIGIN, 'rev-parse', '--verify', '--quiet', 'refs/heads/stable'], { encoding: 'utf8' }).trim()
  } catch {
    return null
  }
}
const record = (tool) => appendFileSync(join(state, 'calls.jsonl'), JSON.stringify({ tool, args, stable: originStable() }) + '\n')
const refuse = (tool) => {
  process.stderr.write('unexpected ' + tool + ' ' + args.join(' ') + '\n')
  process.exit(1)
}
`

const FAKE_NPM = String.raw`
record('npm')
const registry = join(state, 'registry')
if (args[0] === 'view') {
  if (!existsSync(registry)) {
    process.stderr.write('npm error code E404\n')
    process.exit(1)
  }
  process.stdout.write(readFileSync(registry, 'utf8') + '\n')
} else if (args[0] === 'run' && args[1] === 'test:pack-install') {
  const version = JSON.parse(readFileSync('server/package.json', 'utf8')).version
  mkdirSync(flag('--artifact-dir'), { recursive: true })
  writeFileSync(join(flag('--artifact-dir'), 'videobook-' + version + '.tgz'), 'box tarball ' + version + '\n')
} else if (args[0] === 'run') {
  if (args[1] === 'test' && process.env.FAKE_NPM_PUBLISHED_ELSEWHERE) writeFileSync(registry, process.env.FAKE_NPM_PUBLISHED_ELSEWHERE)
} else if (args[0] === 'whoami') {
  process.stdout.write('release-bot\n')
} else if (args[0] === 'publish') {
  if (!args.includes('--dry-run')) writeFileSync(registry, integrity(args[1]))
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
const failedStep = { preflight: 'Verify registry package and OIDC token exchange', publish: 'Pack, install globally, and smoke-test the CLI under npm 12' }
if (args[0] === 'api' && args[1].endsWith('/environments/npm-publish')) {
  if (process.env.FAKE_GH_ENVIRONMENT !== 'present') {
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
  const run = { id: 9001 + runs.length, mode, sha: field('expect_sha'), version: field('expect_version'), conclusion: process.env['FAKE_GH_' + mode.toUpperCase()] || 'success' }
  writeFileSync(runsFile, JSON.stringify([...runs, run]))
  if (mode === 'publish' && run.conclusion === 'success') {
    mkdirSync(artifactDir(run.id), { recursive: true })
    const tarball = join(artifactDir(run.id), 'videobook-' + run.version + '.tgz')
    writeFileSync(tarball, 'runner tarball ' + run.version + '\n')
    writeFileSync(join(state, 'registry'), process.env.FAKE_GH_REGISTRY || integrity(tarball))
  }
  process.stdout.write('https://github.com/justintanner/videobook/actions/runs/' + run.id + '\n')
} else if (args[0] === 'run' && args[1] === 'list') {
  process.stdout.write(JSON.stringify(runs.filter((run) => run.sha === flag('--commit')).map((run) => ({ databaseId: run.id }))))
} else if (args[0] === 'run' && args[1] === 'view') {
  const run = runs.find((candidate) => String(candidate.id) === args[2])
  const steps = run.conclusion === 'success' ? [] : [{ name: failedStep[run.mode], conclusion: 'failure' }]
  process.stdout.write(JSON.stringify({ status: 'completed', conclusion: run.conclusion, jobs: [{ steps }] }))
} else if (args[0] === 'run' && args[1] === 'download') {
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

async function runRelease({ root, repo }: ReleaseFixture, overrides: NodeJS.ProcessEnv = {}): Promise<ReleaseRun> {
  const env = {
    ...gitFreeEnv(),
    PATH: [join(root, 'bin'), process.env.PATH ?? ''].join(delimiter),
    TMPDIR: join(root, 'tmp'),
    FAKE_STATE: join(root, 'state'),
    FAKE_ORIGIN: join(root, 'origin.git'),
    FAKE_GH_NOTES: join(root, 'notes.md'),
    FAKE_GH_STATUS: '0',
    ...overrides,
  }
  const before = (await recordedCalls(root)).length
  const result = await execFileAsync(process.execPath, ['scripts/release.mjs', VERSION, '--push'], { cwd: repo, env, timeout: testBudget(20_000) })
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

function workflowCalls(calls: Call[]): Call[] {
  return calls.filter((call) => call.tool === 'gh' && (call.args[0] === 'workflow' || call.args[0] === 'run'))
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
  suiteRoot = await mkdtemp(join(tmpdir(), 'vb-release-'))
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
    await executable(join(fixture.root, 'bin', 'npm'), '#!/bin/sh\nexit 1\n')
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
  it('pushes stable before dispatching the preflight and the publish run, then releases the workflow artifact', async () => {
    const release = await fixture('first-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const previous = (await remoteRefs(release)).stable
    const run = await runRelease(release, { FAKE_GH_ENVIRONMENT: 'present', FAKE_OP: 'ok' })
    expect(run).toMatchObject({ code: 0, notes: NOTES, leftovers: [] })
    expect(run.stdout).toContain(`publish path: Release workflow, because the preflight run ${RUN_URL}9001 passed`)
    const sent = dispatches(run.calls)
    expect(sent.map((call) => field(call, 'mode'))).toEqual(['preflight', 'publish'])
    for (const call of sent) {
      expect(call.args.slice(2, 7)).toEqual(['release.yml', '--repo', 'justintanner/videobook', '--ref', 'stable'])
      expect(field(call, 'expect_sha')).toBe(commit)
      expect(field(call, 'expect_version')).toBe(VERSION)
      expect(call.stable).toBe(commit)
      expect(run.calls.slice(0, run.calls.indexOf(call)).some(isEnvironmentCheck)).toBe(true)
    }
    expect(previous).not.toBe(commit)
    expect(npmCalls(run.calls, 'publish')).toEqual([])
    const asset = releaseAsset(run.calls)
    expect(asset).toBe(join(release.repo, '.artifacts', `release-${VERSION}`, 'workflow', `videobook-${VERSION}.tgz`))
    expect(await readFile(asset ?? '', 'utf8')).toBe(RUNNER_TARBALL)
    expect(await remoteRefs(release)).toEqual({ stable: commit, main: commit, tag: commit })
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

  it('falls back to the npm token after stable is pushed when the preflight fails', async () => {
    const release = await fixture('first-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const run = await runRelease(release, { FAKE_GH_ENVIRONMENT: 'present', FAKE_OP: 'ok', FAKE_GH_PREFLIGHT: 'failure' })
    expect(run).toMatchObject({ code: 0, notes: NOTES, leftovers: [] })
    expect(run.stdout).toContain(`publish path: npm token, because the preflight run ${RUN_URL}9001 ended failure at the step "Verify registry package and OIDC token exchange"`)
    expect(dispatches(run.calls).map((call) => field(call, 'mode'))).toEqual(['preflight'])
    const tested = join(release.repo, '.artifacts', `release-${VERSION}`, `videobook-${VERSION}.tgz`)
    const publishes = npmCalls(run.calls, 'publish')
    expect(publishes.map((call) => [call.args[1], call.stable])).toEqual([[tested, commit]])
    expect(argAfter(publishes[0], '--userconfig')).toMatch(/videobook-release-npm-/)
    expect(releaseAsset(run.calls)).toBe(tested)
    expect(await readFile(tested, 'utf8')).toBe(BOX_TARBALL)
    expect(await remoteRefs(release)).toEqual({ stable: commit, main: commit, tag: commit })
  })

  it('dispatches nothing and publishes with the token as before when the npm-publish environment is missing', async () => {
    const release = await fixture('first-release')
    const commit = await gitOutput(release.repo, 'rev-parse', 'HEAD')
    const previous = (await remoteRefs(release)).stable
    const run = await runRelease(release, { FAKE_OP: 'ok' })
    expect(run).toMatchObject({ code: 0, notes: NOTES, leftovers: [] })
    expect(run.stdout).toContain('publish path: npm token, because the GitHub environment npm-publish does not exist, so nothing is dispatched')
    expect(run.calls.filter(isEnvironmentCheck)).toHaveLength(1)
    expect(workflowCalls(run.calls)).toEqual([])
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
    expect(workflowCalls(run.calls)).toEqual([])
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
    expect(finished.calls.filter((call) => call.tool === 'gh' && call.args[1] === 'download').map((call) => call.args[2])).toEqual(['9002'])
    expect(await readFile(releaseAsset(finished.calls) ?? '', 'utf8')).toBe(RUNNER_TARBALL)
    expect(await remoteRefs(release)).toEqual({ stable: commit, main: commit, tag: commit })
  })
})
