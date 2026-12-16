import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SECRET_REFERENCE = process.env.VIDEOBOOK_NPM_TOKEN_REFERENCE?.trim() || 'op://apicity/NPM_TOKEN/password'
const REGISTRY = 'https://registry.npmjs.org/'
const PACKAGE = 'videobook'
const STABLE = 'stable'
const ALLOW_SCRIPTS = 'ffmpeg-static,ytdlp-nodejs,@dolthub/doltlite,usearch,onnxruntime-node,esbuild'
const GITHUB_REPOSITORY = 'justintanner/videobook'
const WORKFLOW = 'release.yml'
const ENVIRONMENT = 'npm-publish'
const ARTIFACT = 'videobook-npm-package'
const RUN_POLL_MS = 15_000

function usage() {
  return [
    'Usage: npm run release -- <version> [--dry-run] [--push]',
    '',
    '  <version>   must equal server/package.json and have a ## [<version>] changelog section',
    '  --dry-run   run every gate and npm publish --dry-run, then stop',
    '  --push      publish through the Release workflow when it is ready, push stable,',
    '              main and the tag, and create the GitHub release',
    '',
    'Work lands on main; a release fast-forwards stable to the tested main commit,',
    'and the v<version> tag points at that stable commit. With --push, and when the',
    `GitHub environment ${ENVIRONMENT} exists, the release pushes stable after the gates,`,
    `runs the ${WORKFLOW} preflight there, and dispatches its publish run; npm then holds`,
    'the tarball that workflow packed and tested. After stable is pushed a release only',
    'goes forward: a rerun dispatches the same commit again.',
    '',
    'Without the environment, without --push, or when the preflight fails, the release',
    `publishes the tarball its gates tested with the npm token, read from ${SECRET_REFERENCE}`,
    'with the 1Password CLI into a temporary npmrc that is deleted afterwards. It is never',
    'written to .env.',
    '',
  ].join('\n')
}

function parseOptions(args) {
  const options = { version: null, dryRun: false, push: false }
  for (const arg of args) {
    if (arg === '--dry-run') options.dryRun = true
    else if (arg === '--push') options.push = true
    else if (/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(arg) && !options.version) options.version = arg
    else throw new Error(`Unexpected argument "${arg}".\n\n${usage()}`)
  }
  if (!options.version) throw new Error(usage())
  if (options.dryRun && options.push) throw new Error('--dry-run and --push cannot be combined.')
  return options
}

function log(message) {
  process.stdout.write(`release: ${message}\n`)
}

function fail(message) {
  throw new Error(message)
}

function pause(ms) {
  return new Promise((resolvePause) => setTimeout(resolvePause, ms))
}

function run(command, args, extraEnv = {}) {
  log(`${command} ${args.join(' ')}`)
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { cwd: root, env: { ...process.env, ...extraEnv }, stdio: 'inherit' })
    child.once('error', rejectRun)
    child.once('exit', (code, signal) => code === 0 ? resolveRun() : rejectRun(new Error(`${command} ${args.join(' ')} exited with ${code ?? signal}`)))
  })
}

async function output(command, args, options = {}) {
  const { stdout } = await execFileAsync(command, args, { cwd: root, maxBuffer: 16 * 1024 * 1024, ...options })
  return stdout.trim()
}

async function outputOrNull(command, args, options = {}) {
  try {
    return await output(command, args, options)
  } catch {
    return null
  }
}

async function readJson(path) {
  return JSON.parse(await readFile(join(root, path), 'utf8'))
}

async function verifyRepository(version) {
  const branch = await output('git', ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (branch !== 'main') fail(`Releases are cut from main; this checkout is on ${branch}.`)
  if (await output('git', ['status', '--porcelain'])) fail('The working tree has uncommitted changes; commit them first.')
  const manifest = await readJson('server/package.json')
  if (manifest.name !== PACKAGE) fail(`server/package.json is named ${manifest.name}, expected ${PACKAGE}.`)
  if (manifest.version !== version) fail(`server/package.json is version ${manifest.version}, not ${version}. Run: npm version -w server ${version} --no-git-tag-version`)
  await output(process.execPath, ['scripts/changelog-section.mjs', version])
  return await output('git', ['rev-parse', 'HEAD'])
}

async function verifyStableFastForward(commit) {
  await run('git', ['fetch', 'origin', STABLE])
  const remote = await outputOrNull('git', ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${STABLE}^{commit}`])
  if (!remote) fail(`origin has no ${STABLE} branch; create it from the last release tag first.`)
  if (await outputOrNull('git', ['merge-base', '--is-ancestor', remote, commit]) === null) {
    fail(`origin/${STABLE} (${remote}) has diverged from ${commit}; ${STABLE} only moves by fast-forward from main.`)
  }
  const local = await outputOrNull('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${STABLE}^{commit}`])
  if (local && local !== remote && await outputOrNull('git', ['merge-base', '--is-ancestor', local, commit]) === null) {
    fail(`Local ${STABLE} (${local}) has commits outside the release commit ${commit}; reconcile ${STABLE} by hand.`)
  }
  return remote
}

async function fastForwardStable(commit) {
  await verifyStableFastForward(commit)
  await run('git', ['branch', '--force', STABLE, commit])
}

async function publishedIntegrity(version) {
  return await outputOrNull('npm', ['view', `${PACKAGE}@${version}`, 'dist.integrity', '--registry', REGISTRY])
}

async function localTag(version) {
  return await outputOrNull('git', ['rev-parse', '--verify', '--quiet', `refs/tags/v${version}^{commit}`])
}

async function runGates(artifactDir) {
  await run('npm', ['run', 'lint'])
  await run('npm', ['run', 'check:dead-code'])
  await run('npm', ['run', 'typecheck:test'])
  await run('npm', ['run', 'test'])
  await rm(artifactDir, { recursive: true, force: true })
  await run('npm', ['run', 'test:pack-install', '--', '--artifact-dir', artifactDir])
}

async function testedTarball(artifactDir, version) {
  const name = `${PACKAGE}-${version}.tgz`
  const files = existsSync(artifactDir) ? await readdir(artifactDir) : []
  if (!files.includes(name)) fail(`The pack-and-install gate did not leave ${name} in ${artifactDir}.`)
  return join(artifactDir, name)
}

async function tarballIntegrity(path) {
  return `sha512-${createHash('sha512').update(await readFile(path)).digest('base64')}`
}

async function readNpmToken() {
  const token = await outputOrNull('op', ['read', SECRET_REFERENCE])
  if (!token) fail(`Could not read ${SECRET_REFERENCE}. Sign in to the 1Password CLI (op whoami) and retry.`)
  if (!token.startsWith('npm_')) fail(`${SECRET_REFERENCE} does not hold a granular npm token (expected the npm_ prefix).`)
  return token
}

async function withNpmCredential(action) {
  const directory = await mkdtemp(join(tmpdir(), 'videobook-release-npm-'))
  const npmrc = join(directory, 'npmrc')
  try {
    const token = await readNpmToken()
    await writeFile(npmrc, `//registry.npmjs.org/:_authToken=${token}\nregistry=${REGISTRY}\n`, { mode: 0o600 })
    return await action(npmrc)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function npmAccount(npmrc) {
  const account = await outputOrNull('npm', ['whoami', '--userconfig', npmrc, '--registry', REGISTRY])
  if (!account) fail(`npm rejected the token from ${SECRET_REFERENCE}; see ~/apicity/RELEASE.md, "Rotating the npm publish token".`)
  return account
}

async function verifyNpmCredential() {
  const account = await withNpmCredential(npmAccount)
  log(`npm credential from ${SECRET_REFERENCE} authenticates as ${account}`)
}

async function publishTarball(tarball, dryRun) {
  await withNpmCredential(async (npmrc) => {
    log(`publishing as ${await npmAccount(npmrc)}`)
    const args = ['publish', tarball, '--access', 'public', '--tag', 'latest', '--userconfig', npmrc, '--registry', REGISTRY]
    await run('npm', dryRun ? [...args, '--dry-run'] : args)
  })
}

async function environmentExists() {
  return await outputOrNull('gh', ['api', `repos/${GITHUB_REPOSITORY}/environments/${ENVIRONMENT}`, '--jq', '.name']) === ENVIRONMENT
}

async function workflowOnStable() {
  return await outputOrNull('git', ['cat-file', '-e', `refs/remotes/origin/${STABLE}:.github/workflows/${WORKFLOW}`]) !== null
}

async function publishRoute(push) {
  if (!push) return { workflow: false, reason: `--push was not given, and the Release workflow publishes only what origin/${STABLE} holds` }
  if (!(await environmentExists())) return { workflow: false, reason: `the GitHub environment ${ENVIRONMENT} does not exist, so nothing is dispatched` }
  return { workflow: true, onStable: await workflowOnStable() }
}

async function checkNpmCredential(route) {
  if (!route.workflow || !route.onStable) {
    await verifyNpmCredential()
    return
  }
  try {
    await verifyNpmCredential()
  } catch (error) {
    log(`the npm token fallback is unavailable, so the release depends on the Release workflow: ${error.message}`)
  }
}

function runUrl(id) {
  return `https://github.com/${GITHUB_REPOSITORY}/actions/runs/${id}`
}

async function workflowRunIds(commit) {
  const listed = await output('gh', ['run', 'list', '--repo', GITHUB_REPOSITORY, '--workflow', WORKFLOW, '--branch', STABLE, '--event', 'workflow_dispatch', '--commit', commit, '--limit', '50', '--json', 'databaseId'])
  return JSON.parse(listed || '[]').map((entry) => entry.databaseId)
}

async function dispatchedRunId(commit, before) {
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const id = (await workflowRunIds(commit)).find((candidate) => !before.includes(candidate))
    if (id) return id
    await pause(5_000)
  }
  return fail(`GitHub listed no new ${WORKFLOW} run on ${STABLE} at ${commit} within two minutes of the dispatch.`)
}

function failedStep(view) {
  const step = (view.jobs ?? []).flatMap((job) => job.steps ?? []).find((candidate) => candidate.conclusion === 'failure')
  return step ? ` at the step "${step.name}"` : ''
}

async function waitForRun(id, mode, minutes) {
  log(`waiting for the ${mode} run ${runUrl(id)}`)
  for (let waited = 0; waited <= minutes * 60_000; waited += RUN_POLL_MS) {
    const view = JSON.parse(await output('gh', ['run', 'view', String(id), '--repo', GITHUB_REPOSITORY, '--json', 'status,conclusion,jobs']))
    if (view.status === 'completed' && view.conclusion === 'success') return { id, ok: true, summary: `the ${mode} run ${runUrl(id)} passed` }
    if (view.status === 'completed') return { id, ok: false, summary: `the ${mode} run ${runUrl(id)} ended ${view.conclusion}${failedStep(view)}` }
    await pause(RUN_POLL_MS)
  }
  return fail(`The ${mode} run ${runUrl(id)} did not finish within ${minutes} minutes.`)
}

async function runWorkflow(mode, commit, version, minutes) {
  if (!(await environmentExists())) return { ok: false, summary: `the GitHub environment ${ENVIRONMENT} does not exist, so nothing was dispatched` }
  const before = await workflowRunIds(commit)
  await run('gh', ['workflow', 'run', WORKFLOW, '--repo', GITHUB_REPOSITORY, '--ref', STABLE, '-f', `mode=${mode}`, '-f', `expect_sha=${commit}`, '-f', `expect_version=${version}`])
  return await waitForRun(await dispatchedRunId(commit, before), mode, minutes)
}

async function preflightRun(commit, version) {
  try {
    return await runWorkflow('preflight', commit, version, 20)
  } catch (error) {
    return { ok: false, summary: `the preflight did not finish: ${error.message}` }
  }
}

async function downloadArtifact(id, version, artifactDir) {
  const directory = join(artifactDir, 'workflow')
  await rm(directory, { recursive: true, force: true })
  await run('gh', ['run', 'download', String(id), '--repo', GITHUB_REPOSITORY, '--name', ARTIFACT, '--dir', directory])
  const tarball = join(directory, `${PACKAGE}-${version}.tgz`)
  if (!existsSync(tarball)) fail(`The ${ARTIFACT} artifact of ${runUrl(id)} holds no ${PACKAGE}-${version}.tgz.`)
  return tarball
}

async function publishThroughWorkflow(version, commit, artifactDir, tested) {
  const preflight = await preflightRun(commit, version)
  const shown = await publishedIntegrity(version)
  if (shown) fail(`npm already shows ${PACKAGE}@${version} (${shown}), so it is not uploaded again.`)
  if (!preflight.ok) {
    log(`publish path: npm token, because ${preflight.summary}`)
    await publishTarball(tested, false)
    return tested
  }
  log(`publish path: Release workflow, because ${preflight.summary}`)
  const published = await runWorkflow('publish', commit, version, 90)
  if (!published.ok) fail(`The release stopped: ${published.summary}.`)
  return await downloadArtifact(published.id, version, artifactDir)
}

async function publishFromStable(version, commit, artifactDir, tested) {
  await fastForwardStable(commit)
  await run('git', ['push', 'origin', STABLE])
  try {
    return await publishThroughWorkflow(version, commit, artifactDir, tested)
  } catch (error) {
    return fail([
      error instanceof Error ? error.message : String(error),
      `origin/${STABLE} is at ${commit}, and after ${STABLE} is pushed a release only goes forward.`,
      `If a run reached its publish step, wait until npm shows ${PACKAGE}@${version} or 30 minutes pass.`,
      `Then rerun npm run release -- ${version} --push: it finishes a version npm shows and otherwise dispatches the same commit again without the gates.`,
    ].join(' '))
  }
}

async function publishFromBox(reason, commit, tested) {
  log(`publish path: npm token, because ${reason}`)
  await fastForwardStable(commit)
  await publishTarball(tested, false)
  return tested
}

async function waitForRegistry(version, expected) {
  log('waiting for the registry; npm can take several minutes to process a publish')
  for (let attempt = 0; attempt < 180; attempt += 1) {
    const integrity = await publishedIntegrity(version)
    if (integrity === expected) return
    if (integrity) fail(`The registry has ${PACKAGE}@${version} with integrity ${integrity}, not the tested ${expected}.`)
    await pause(5_000)
  }
  fail(`${PACKAGE}@${version} did not appear on the registry within 15 minutes. Rerun npm run release -- ${version} to finish once it does.`)
}

async function installFromRegistry(version) {
  const prefix = await mkdtemp(join(tmpdir(), 'videobook-release-install-'))
  try {
    await mkdir(join(prefix, 'lib', 'node_modules'), { recursive: true })
    await run('npm', ['install', '-g', `${PACKAGE}@${version}`, '--prefix', prefix, '--registry', REGISTRY, '--no-audit', '--no-fund', `--allow-scripts=${ALLOW_SCRIPTS}`])
    const reported = await output(join(prefix, 'bin', 'videobook'), ['--version'], { env: { ...process.env, VIDEOBOOK_HOME: join(prefix, 'home') } })
    if (!reported.startsWith(`videobook ${version} `)) fail(`The installed command reported "${reported}".`)
    log(`installed from npm: ${reported}`)
  } finally {
    await rm(prefix, { recursive: true, force: true })
  }
}

async function tagRelease(version, commit) {
  const tagged = await localTag(version)
  if (tagged === commit) return
  if (tagged) fail(`Tag v${version} already points at ${tagged}, not ${commit}.`)
  await run('git', ['tag', '-a', `v${version}`, '-m', `videobook ${version}`, commit])
}

async function pushRelease(version, tarball) {
  const directory = await mkdtemp(join(tmpdir(), 'videobook-release-notes-'))
  try {
    const notes = join(directory, 'notes.md')
    await writeFile(notes, `${await output(process.execPath, ['scripts/changelog-section.mjs', version])}\n`)
    await run('git', ['push', 'origin', STABLE])
    await run('git', ['push', 'origin', `v${version}`])
    await run('git', ['push', 'origin', 'main'])
    const assets = tarball && existsSync(tarball) ? [tarball] : []
    await run('gh', ['release', 'create', `v${version}`, ...assets, '--title', `videobook ${version}`, '--notes-file', notes])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function printNextSteps(version, pushed) {
  if (pushed) {
    log(`done: ${PACKAGE}@${version} is on npm, v${version} is pushed, and the GitHub release exists`)
    return
  }
  log(`done: ${PACKAGE}@${version} is on npm, ${STABLE} is fast-forwarded and tagged v${version} locally`)
  log(`to publish the tag and GitHub release: npm run release -- ${version} --push`)
}

async function recordedCommit(artifactDir, head) {
  const path = join(artifactDir, 'release-commit')
  if (!existsSync(path)) return head
  const recorded = (await readFile(path, 'utf8')).trim()
  if (await outputOrNull('git', ['merge-base', '--is-ancestor', recorded, head]) === null) {
    fail(`The tested tarball came from ${recorded}, which is not an ancestor of HEAD.`)
  }
  return recorded
}

async function artifactRunIds(commit) {
  const listed = await outputOrNull('gh', ['api', `repos/${GITHUB_REPOSITORY}/actions/artifacts?name=${ARTIFACT}&per_page=100`])
  const artifacts = listed ? JSON.parse(listed).artifacts ?? [] : []
  return artifacts
    .filter((artifact) => !artifact.expired && artifact.workflow_run?.head_sha === commit)
    .map((artifact) => artifact.workflow_run.id)
    .sort((left, right) => right - left)
}

async function publishedTarball(version, artifactDir, published) {
  const local = [join(artifactDir, `${PACKAGE}-${version}.tgz`), join(artifactDir, 'workflow', `${PACKAGE}-${version}.tgz`)]
  for (const path of local) {
    if (existsSync(path) && await tarballIntegrity(path) === published) return path
  }
  const commitFile = join(artifactDir, 'release-commit')
  if (!existsSync(commitFile)) return null
  for (const id of await artifactRunIds((await readFile(commitFile, 'utf8')).trim())) {
    const tarball = await downloadArtifact(id, version, artifactDir).catch(() => null)
    if (tarball && await tarballIntegrity(tarball) === published) return tarball
  }
  return null
}

async function finishPublishedRelease(options, head, artifactDir, published) {
  if (options.dryRun) fail(`${PACKAGE}@${options.version} is already published; there is nothing to dry-run.`)
  const tarball = await publishedTarball(options.version, artifactDir, published)
  const commit = tarball ? await recordedCommit(artifactDir, head) : head
  const tagged = await localTag(options.version)
  if (!tarball && !tagged) {
    fail(`${PACKAGE}@${options.version} is already on npm with ${published}, which matches neither a tested tarball, a Release workflow artifact, nor a v${options.version} tag.`)
  }
  log(`${PACKAGE}@${options.version} is already on npm (${published}); finishing the release`)
  await installFromRegistry(options.version)
  await fastForwardStable(tagged ?? commit)
  await tagRelease(options.version, tagged ?? commit)
  if (options.push) await pushRelease(options.version, tarball)
  printNextSteps(options.version, options.push)
}

async function gatedCommitOnStable(artifactDir, version, commit, remoteStable) {
  const commitFile = join(artifactDir, 'release-commit')
  if (remoteStable !== commit || !existsSync(commitFile)) return false
  if ((await readFile(commitFile, 'utf8')).trim() !== commit) return false
  return existsSync(join(artifactDir, `${PACKAGE}-${version}.tgz`))
}

async function gatedTarball(version, commit, artifactDir, resumable) {
  if (resumable) {
    log(`origin/${STABLE} already holds the gated release commit ${commit}; resuming without the gates`)
    return await testedTarball(artifactDir, version)
  }
  await runGates(artifactDir)
  await writeFile(join(artifactDir, 'release-commit'), `${commit}\n`)
  return await testedTarball(artifactDir, version)
}

async function dryRunRelease(version, commit, artifactDir) {
  await verifyNpmCredential()
  const tarball = await gatedTarball(version, commit, artifactDir, false)
  await publishTarball(tarball, true)
  log(`dry run complete: ${tarball} (${await tarballIntegrity(tarball)}) passed every gate and was not published`)
}

async function release(options) {
  const commit = await verifyRepository(options.version)
  const artifactDir = join(root, '.artifacts', `release-${options.version}`)
  const published = await publishedIntegrity(options.version)
  if (published) {
    await finishPublishedRelease(options, commit, artifactDir, published)
    return
  }
  const remoteStable = await verifyStableFastForward(commit)
  if (options.dryRun) {
    await dryRunRelease(options.version, commit, artifactDir)
    return
  }
  const route = await publishRoute(options.push)
  await checkNpmCredential(route)
  const resumable = await gatedCommitOnStable(artifactDir, options.version, commit, remoteStable)
  const tested = await gatedTarball(options.version, commit, artifactDir, resumable)
  const tarball = route.workflow
    ? await publishFromStable(options.version, commit, artifactDir, tested)
    : await publishFromBox(route.reason, commit, tested)
  await waitForRegistry(options.version, await tarballIntegrity(tarball))
  await installFromRegistry(options.version)
  await tagRelease(options.version, commit)
  if (options.push) await pushRelease(options.version, tarball)
  printNextSteps(options.version, options.push)
}

try {
  await release(parseOptions(process.argv.slice(2)))
} catch (error) {
  process.stderr.write(`release: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
