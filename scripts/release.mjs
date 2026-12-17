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
const TRUSTED_PUBLISHER_STEP_NAME = 'Require an npm trusted publisher'
const PUBLISH_STEP_NAME = 'Publish package tarball via npm trusted publishing'
const PUBLISH_RUN_TITLE = 'Release (publish)'
const PREFLIGHT_RUN_TITLE = 'Release (preflight)'
const DRY_RUN_TITLE = 'Release (dry-run)'
const TOKEN_PUBLISHED_MARKER = 'token-published'

const DISPATCH_WAIT_MINUTES = 2
const PREFLIGHT_WAIT_MINUTES = 20
const PUBLISH_WAIT_MINUTES = 90
const REGISTRY_WAIT_MINUTES = 30
const TEST_OVERRIDES_ENABLED = process.env.VIDEOBOOK_RELEASE_TEST_OVERRIDES === '1'

function envNonNegativeInt(name, fallback) {
  if (!TEST_OVERRIDES_ENABLED) return fallback
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  const value = Number.parseInt(raw, 10)
  return Number.isInteger(value) && value >= 0 ? value : fallback
}

function envPositiveInt(name, fallback) {
  if (!TEST_OVERRIDES_ENABLED) return fallback
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  const value = Number.parseInt(raw, 10)
  return Number.isInteger(value) && value > 0 ? value : fallback
}

const DISPATCH_POLL_MS = envNonNegativeInt('VIDEOBOOK_RELEASE_DISPATCH_POLL_MS', 5_000)
const DISPATCH_POLL_ATTEMPTS = envPositiveInt('VIDEOBOOK_RELEASE_DISPATCH_POLLS', Math.ceil((DISPATCH_WAIT_MINUTES * 60_000) / 5_000))
const RUN_POLL_MS = envNonNegativeInt('VIDEOBOOK_RELEASE_RUN_POLL_MS', 15_000)
const PREFLIGHT_RUN_POLLS = envPositiveInt('VIDEOBOOK_RELEASE_PREFLIGHT_POLLS', Math.ceil((PREFLIGHT_WAIT_MINUTES * 60_000) / 15_000) + 1)
const PUBLISH_RUN_POLLS = envPositiveInt('VIDEOBOOK_RELEASE_PUBLISH_POLLS', Math.ceil((PUBLISH_WAIT_MINUTES * 60_000) / 15_000) + 1)
const REGISTRY_POLL_MS = envNonNegativeInt('VIDEOBOOK_RELEASE_REGISTRY_POLL_MS', 5_000)
const REGISTRY_POLL_ATTEMPTS = envPositiveInt('VIDEOBOOK_RELEASE_REGISTRY_POLLS', Math.ceil((REGISTRY_WAIT_MINUTES * 60_000) / 5_000))
const RETRY_BASE_MS = envNonNegativeInt('VIDEOBOOK_RELEASE_RETRY_BASE_MS', 2_000)
const RETRY_ATTEMPTS = envPositiveInt('VIDEOBOOK_RELEASE_RETRY_ATTEMPTS', 4)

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
    'goes forward: a rerun resumes without the gates if a run failed before publishing,',
    'or waits for the registry if a publish run or token upload already started.',
    '',
    'Without the environment (HTTP 404), without --push, or when a completed preflight',
    `run fails at its "${TRUSTED_PUBLISHER_STEP_NAME}" step (the OIDC exchange answered`,
    '401, 403 or 404), the release publishes the tarball its gates tested with',
    `the npm token, read from ${SECRET_REFERENCE} with the 1Password CLI into a temporary`,
    'npmrc that is deleted afterwards. It is never written to .env.',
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

function errorDetail(error) {
  const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : ''
  const stdout = typeof error?.stdout === 'string' ? error.stdout.trim() : ''
  const combined = [stderr, stdout].filter(Boolean).join('\n')
  if (combined) return combined
  return error instanceof Error ? error.message : String(error)
}

function firstLine(text) {
  const line = text.split('\n').map((entry) => entry.trim()).find((entry) => entry.length > 0)
  return line ?? text
}

function isNpmNotFound(error) {
  return /\bE404\b/.test(errorDetail(error))
}

function isGithubNotFound(error) {
  const detail = errorDetail(error)
  return /\bHTTP 404\b/.test(detail) || /"status"\s*:\s*"404"/.test(detail)
}

async function retryRead(label, action) {
  let lastError
  for (let attempt = 0; attempt < RETRY_ATTEMPTS; attempt += 1) {
    try {
      return await action()
    } catch (error) {
      lastError = error
      if (attempt + 1 >= RETRY_ATTEMPTS) break
      const delayMs = RETRY_BASE_MS * (2 ** attempt)
      log(`${label} failed (attempt ${attempt + 1}/${RETRY_ATTEMPTS}), retrying in ${delayMs}ms: ${firstLine(errorDetail(error))}`)
      await pause(delayMs)
    }
  }
  return fail(`${label} failed after ${RETRY_ATTEMPTS} attempts: ${firstLine(errorDetail(lastError))}`)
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

async function queryPublishedIntegrity(version) {
  try {
    const value = await output('npm', ['view', `${PACKAGE}@${version}`, 'dist.integrity', '--registry', REGISTRY])
    if (!value) fail(`npm view ${PACKAGE}@${version} dist.integrity returned no integrity.`)
    return value
  } catch (error) {
    if (isNpmNotFound(error)) return null
    throw error
  }
}

async function publishedIntegrity(version) {
  return await retryRead(`npm view ${PACKAGE}@${version}`, () => queryPublishedIntegrity(version))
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

function tokenPublishRecord(artifactDir) {
  return join(artifactDir, TOKEN_PUBLISHED_MARKER)
}

async function publishTarball(tarball, dryRun, markerPath = null) {
  await withNpmCredential(async (npmrc) => {
    log(`publishing as ${await npmAccount(npmrc)}`)
    const args = ['publish', tarball, '--access', 'public', '--tag', 'latest', '--userconfig', npmrc, '--registry', REGISTRY]
    if (!dryRun && markerPath) {
      await writeFile(markerPath, `${await tarballIntegrity(tarball)}\n`)
    }
    await run('npm', dryRun ? [...args, '--dry-run'] : args)
  })
}

async function environmentExists() {
  return await retryRead(`GitHub environment ${ENVIRONMENT} check`, async () => {
    try {
      const name = await output('gh', ['api', `repos/${GITHUB_REPOSITORY}/environments/${ENVIRONMENT}`, '--jq', '.name'])
      if (name === ENVIRONMENT) return true
      return fail(`GitHub returned unexpected environment name "${name}" for ${ENVIRONMENT}.`)
    } catch (error) {
      if (isGithubNotFound(error)) return false
      throw error
    }
  })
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

function isActiveRunStatus(status) {
  return status !== 'completed'
}

async function workflowRuns(commit) {
  return await retryRead(`GitHub ${WORKFLOW} run list`, async () => {
    const listed = await output('gh', [
      'run', 'list',
      '--repo', GITHUB_REPOSITORY,
      '--workflow', WORKFLOW,
      '--branch', STABLE,
      '--event', 'workflow_dispatch',
      '--commit', commit,
      '--limit', '50',
      '--json', 'databaseId,status,conclusion,displayTitle',
    ])
    const parsed = JSON.parse(listed || '[]')
    if (!Array.isArray(parsed)) fail(`GitHub returned non-array ${WORKFLOW} run list.`)
    return parsed
  })
}

async function viewWorkflowRun(id) {
  return await retryRead(`GitHub run ${id} status check`, async () => {
    const raw = await output('gh', ['run', 'view', String(id), '--repo', GITHUB_REPOSITORY, '--json', 'status,conclusion,displayTitle,jobs'])
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') fail(`GitHub returned invalid status payload for run ${id}.`)
    return parsed
  })
}

function assertNoActiveWorkflowRun(runs, commit) {
  const active = runs.find((candidate) => isActiveRunStatus(candidate.status))
  if (!active) return
  fail(`A Release workflow run is already ${active.status} for ${commit}: ${runUrl(active.databaseId)}. Wait for it to finish before rerunning; no second publish was started.`)
}

function publishStepMayHaveRun(view) {
  return (view.jobs ?? [])
    .flatMap((job) => job.steps ?? [])
    .some((step) => step.name === PUBLISH_STEP_NAME && step.conclusion !== 'skipped')
}

async function isCompletedPublishRun(entry) {
  if (entry.status !== 'completed') return false
  if (entry.displayTitle === PREFLIGHT_RUN_TITLE || entry.displayTitle === DRY_RUN_TITLE) return false
  if (entry.displayTitle === PUBLISH_RUN_TITLE && entry.conclusion === 'success') return true
  const view = await viewWorkflowRun(entry.databaseId)
  if (view.displayTitle === PREFLIGHT_RUN_TITLE || view.displayTitle === DRY_RUN_TITLE) return false
  if (view.displayTitle === PUBLISH_RUN_TITLE && view.conclusion === 'success') return true
  return publishStepMayHaveRun(view)
}

async function findCompletedPublishRun(runs) {
  const ordered = [...runs].sort((left, right) => right.databaseId - left.databaseId)
  for (const entry of ordered) {
    if (await isCompletedPublishRun(entry)) return entry
  }
  return null
}

async function dispatchedRunId(commit, before) {
  for (let attempt = 0; attempt < DISPATCH_POLL_ATTEMPTS; attempt += 1) {
    const runs = await workflowRuns(commit)
    const match = runs.find((candidate) => !before.includes(candidate.databaseId))
    if (match) return match.databaseId
    if (attempt + 1 < DISPATCH_POLL_ATTEMPTS) await pause(DISPATCH_POLL_MS)
  }
  return fail(`GitHub listed no new ${WORKFLOW} run on ${STABLE} at ${commit} within ${DISPATCH_WAIT_MINUTES} minutes of the dispatch.`)
}

function failedStepName(view) {
  const step = (view.jobs ?? []).flatMap((job) => job.steps ?? []).find((candidate) => candidate.conclusion === 'failure')
  return step ? step.name : null
}

async function waitForRun(id, mode, minutes, maxPolls) {
  log(`waiting for the ${mode} run ${runUrl(id)}`)
  for (let poll = 0; poll < maxPolls; poll += 1) {
    const view = await viewWorkflowRun(id)
    if (view.status === 'completed' && view.conclusion === 'success') {
      return { status: 'passed', id, conclusion: view.conclusion, failedStep: null, summary: `the ${mode} run ${runUrl(id)} passed` }
    }
    if (view.status === 'completed') {
      const step = failedStepName(view)
      const conclusion = view.conclusion ?? 'unknown'
      return {
        status: 'failed',
        id,
        conclusion,
        failedStep: step,
        summary: `the ${mode} run ${runUrl(id)} ended ${conclusion}${step ? ` at the step "${step}"` : ''}`,
      }
    }
    if (poll + 1 < maxPolls) await pause(RUN_POLL_MS)
  }
  return fail(`The ${mode} run ${runUrl(id)} did not finish within ${minutes} minutes.`)
}

async function runWorkflow(mode, commit, version, minutes, maxPolls) {
  if (!(await environmentExists())) {
    return {
      status: 'missing-environment',
      id: null,
      conclusion: null,
      failedStep: null,
      summary: `the GitHub environment ${ENVIRONMENT} does not exist, so nothing was dispatched`,
    }
  }
  const existingRuns = await workflowRuns(commit)
  assertNoActiveWorkflowRun(existingRuns, commit)
  if (mode === 'publish') {
    const completed = await findCompletedPublishRun(existingRuns)
    if (completed) {
      log(`found completed publish run ${runUrl(completed.databaseId)} for ${commit}; skipping second publish dispatch`)
      return { status: 'passed', id: completed.databaseId, conclusion: completed.conclusion ?? 'unknown', failedStep: null, summary: `the publish run ${runUrl(completed.databaseId)} already reached the publish step` }
    }
  }
  const before = existingRuns.map((entry) => entry.databaseId)
  await run('gh', ['workflow', 'run', WORKFLOW, '--repo', GITHUB_REPOSITORY, '--ref', STABLE, '-f', `mode=${mode}`, '-f', `expect_sha=${commit}`, '-f', `expect_version=${version}`])
  const id = await dispatchedRunId(commit, before)
  return await waitForRun(id, mode, minutes, maxPolls)
}

async function downloadArtifact(id, version, artifactDir) {
  const directory = join(artifactDir, 'workflow')
  return await retryRead(`GitHub artifact download for run ${id}`, async () => {
    await rm(directory, { recursive: true, force: true })
    await run('gh', ['run', 'download', String(id), '--repo', GITHUB_REPOSITORY, '--name', ARTIFACT, '--dir', directory])
    const tarball = join(directory, `${PACKAGE}-${version}.tgz`)
    if (!existsSync(tarball)) fail(`The ${ARTIFACT} artifact of ${runUrl(id)} holds no ${PACKAGE}-${version}.tgz.`)
    return tarball
  })
}

async function localPriorPublish(version, artifactDir) {
  const localWorkflowTarball = join(artifactDir, 'workflow', `${PACKAGE}-${version}.tgz`)
  if (existsSync(localWorkflowTarball)) {
    return {
      kind: 'workflow',
      recordPath: localWorkflowTarball,
      tarball: localWorkflowTarball,
      expectedIntegrity: await tarballIntegrity(localWorkflowTarball),
    }
  }
  const tokenRecord = tokenPublishRecord(artifactDir)
  if (existsSync(tokenRecord)) {
    const expectedIntegrity = (await readFile(tokenRecord, 'utf8')).trim()
    if (!/^sha512-[A-Za-z0-9+/=]+$/.test(expectedIntegrity)) {
      fail(`The token publish record ${tokenRecord} does not hold a valid sha512 integrity.`)
    }
    const tested = join(artifactDir, `${PACKAGE}-${version}.tgz`)
    if (existsSync(tested)) {
      const testedIntegrity = await tarballIntegrity(tested)
      if (testedIntegrity !== expectedIntegrity) {
        fail(`The tested tarball ${tested} (${testedIntegrity}) does not match the recorded token publish ${expectedIntegrity}.`)
      }
    }
    return {
      kind: 'token',
      recordPath: tokenRecord,
      tarball: existsSync(tested) ? tested : null,
      expectedIntegrity,
    }
  }
  return null
}

async function priorWorkflowPublish(version, commit, artifactDir) {
  const runs = await workflowRuns(commit)
  assertNoActiveWorkflowRun(runs, commit)
  const completedPublish = await findCompletedPublishRun(runs)
  if (!completedPublish) return null
  if (completedPublish.conclusion === 'success') {
    log(`found completed publish run ${runUrl(completedPublish.databaseId)} for ${commit}; skipping publish and waiting for the registry`)
  } else {
    log(`found completed publish run ${runUrl(completedPublish.databaseId)} (${completedPublish.conclusion ?? 'unknown'}) for ${commit} that reached the publish step; skipping publish and waiting for the registry`)
  }
  const tarball = await downloadArtifact(completedPublish.databaseId, version, artifactDir)
  return {
    kind: 'workflow',
    recordPath: tarball,
    tarball,
    expectedIntegrity: await tarballIntegrity(tarball),
  }
}

async function assertSafeToTokenPublish(commit) {
  const runs = await workflowRuns(commit)
  assertNoActiveWorkflowRun(runs, commit)
  const completedPublish = await findCompletedPublishRun(runs)
  if (completedPublish) {
    if (completedPublish.conclusion === 'success') {
      fail(`A completed publish run ${runUrl(completedPublish.databaseId)} already exists for ${commit}; refusing to publish again with the npm token.`)
    }
    fail(`A completed publish run ${runUrl(completedPublish.databaseId)} (${completedPublish.conclusion ?? 'unknown'}) already reached the publish step for ${commit}; refusing to publish again with the npm token.`)
  }
}

async function publishThroughWorkflow(version, commit, artifactDir, tested) {
  const preflight = await runWorkflow('preflight', commit, version, PREFLIGHT_WAIT_MINUTES, PREFLIGHT_RUN_POLLS)
  const shown = await publishedIntegrity(version)
  if (shown) fail(`npm already shows ${PACKAGE}@${version} (${shown}), so it is not uploaded again.`)
  if (preflight.status === 'missing-environment') {
    await assertSafeToTokenPublish(commit)
    log(`publish path: npm token, because ${preflight.summary}`)
    await publishTarball(tested, false, tokenPublishRecord(artifactDir))
    return tested
  }
  if (preflight.status === 'failed') {
    if (preflight.conclusion === 'failure' && preflight.failedStep === TRUSTED_PUBLISHER_STEP_NAME) {
      await assertSafeToTokenPublish(commit)
      log(`publish path: npm token, because ${preflight.summary}`)
      await publishTarball(tested, false, tokenPublishRecord(artifactDir))
      return tested
    }
    fail(`The release stopped without falling back to the npm token: ${preflight.summary}.`)
  }
  log(`publish path: Release workflow, because ${preflight.summary}`)
  const published = await runWorkflow('publish', commit, version, PUBLISH_WAIT_MINUTES, PUBLISH_RUN_POLLS)
  if (published.status !== 'passed') fail(`The release stopped: ${published.summary}.`)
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
      `If a run failed before its publish step, rerun npm run release -- ${version} --push to resume without the gates.`,
      `If a run reached its publish step, wait up to ${REGISTRY_WAIT_MINUTES} minutes for npm to show ${PACKAGE}@${version}; once it does, rerun npm run release -- ${version} --push to finish.`,
      `If npm still does not show ${PACKAGE}@${version} after ${REGISTRY_WAIT_MINUTES} minutes, do not upload again and do not dispatch again: the version is held or staged; stop and mail the mayor.`,
    ].join(' '))
  }
}

async function publishFromBox(reason, commit, artifactDir, tested) {
  await assertSafeToTokenPublish(commit)
  log(`publish path: npm token, because ${reason}`)
  await fastForwardStable(commit)
  await publishTarball(tested, false, tokenPublishRecord(artifactDir))
  return tested
}

async function waitForRegistry(version, expected, push) {
  log('waiting for the registry; npm can take several minutes to process a publish')
  for (let attempt = 0; attempt < REGISTRY_POLL_ATTEMPTS; attempt += 1) {
    let integrity = null
    try {
      integrity = await queryPublishedIntegrity(version)
    } catch (error) {
      log(`npm view ${PACKAGE}@${version} failed while waiting for the registry (poll ${attempt + 1}/${REGISTRY_POLL_ATTEMPTS}), retrying: ${firstLine(errorDetail(error))}`)
    }
    if (integrity === expected) return
    if (integrity) fail(`The registry has ${PACKAGE}@${version} with integrity ${integrity}, not the tested ${expected}.`)
    if (attempt + 1 < REGISTRY_POLL_ATTEMPTS) await pause(REGISTRY_POLL_MS)
  }
  const rerun = push ? `npm run release -- ${version} --push` : `npm run release -- ${version}`
  fail(`${PACKAGE}@${version} did not appear on the registry within ${REGISTRY_WAIT_MINUTES} minutes. Do not upload again and do not dispatch again; the version is likely held or staged on npm. Stop and mail the mayor. Once npm shows ${PACKAGE}@${version}, finish with: ${rerun}`)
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
  return await retryRead(`GitHub ${ARTIFACT} artifact list`, async () => {
    const listed = await output('gh', ['api', `repos/${GITHUB_REPOSITORY}/actions/artifacts?name=${ARTIFACT}&per_page=100`])
    const artifacts = listed ? JSON.parse(listed).artifacts ?? [] : []
    return artifacts
      .filter((artifact) => !artifact.expired && artifact.workflow_run?.head_sha === commit)
      .map((artifact) => artifact.workflow_run.id)
      .sort((left, right) => right - left)
  })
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

async function finishPriorPublish(options, commit, artifactDir, prior) {
  const releaseCommit = await recordedCommit(artifactDir, commit)
  await verifyStableFastForward(releaseCommit)
  await waitForRegistry(options.version, prior.expectedIntegrity, options.push)
  await installFromRegistry(options.version)
  await fastForwardStable(releaseCommit)
  await tagRelease(options.version, releaseCommit)
  if (options.push) await pushRelease(options.version, prior.tarball)
  printNextSteps(options.version, options.push)
}

async function release(options) {
  const commit = await verifyRepository(options.version)
  const artifactDir = join(root, '.artifacts', `release-${options.version}`)
  if (!options.dryRun) {
    const localPrior = await localPriorPublish(options.version, artifactDir)
    if (localPrior) {
      if (localPrior.kind === 'workflow') {
        log(`found downloaded workflow artifact ${localPrior.recordPath}; skipping publish and waiting for the registry`)
      } else {
        log(`found recorded token publish ${localPrior.recordPath}; skipping publish and waiting for the registry`)
      }
      await finishPriorPublish(options, commit, artifactDir, localPrior)
      return
    }
  }
  const published = await publishedIntegrity(options.version)
  if (published) {
    await finishPublishedRelease(options, commit, artifactDir, published)
    return
  }
  const remoteStable = await verifyStableFastForward(commit)
  if (options.dryRun) {
    const localPrior = await localPriorPublish(options.version, artifactDir)
    if (localPrior) fail(`${PACKAGE}@${options.version} already has a recorded publish in ${artifactDir}; refusing to dry-run.`)
    await dryRunRelease(options.version, commit, artifactDir)
    return
  }
  const existingWorkflow = await priorWorkflowPublish(options.version, commit, artifactDir)
  if (existingWorkflow) {
    await finishPriorPublish(options, commit, artifactDir, existingWorkflow)
    return
  }
  const route = await publishRoute(options.push)
  await checkNpmCredential(route)
  const resumable = await gatedCommitOnStable(artifactDir, options.version, commit, remoteStable)
  const tested = await gatedTarball(options.version, commit, artifactDir, resumable)
  const tarball = route.workflow
    ? await publishFromStable(options.version, commit, artifactDir, tested)
    : await publishFromBox(route.reason, commit, artifactDir, tested)
  await waitForRegistry(options.version, await tarballIntegrity(tarball), options.push)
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
