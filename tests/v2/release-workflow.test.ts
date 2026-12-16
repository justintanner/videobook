import { execFile } from 'node:child_process'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { testBudget } from '../../server/src/test-budget.js'

const execFileAsync = promisify(execFile)
const REPO_ROOT = resolve(import.meta.dirname, '..', '..')
const WORKFLOW_PATH = join(REPO_ROOT, '.github', 'workflows', 'release.yml')
const SERVER_MANIFEST_PATH = join(REPO_ROOT, 'server', 'package.json')
const EXPECTED_REPOSITORY_URL = 'git+https://github.com/justintanner/videobook.git'
const SHA_PINNED_ACTION = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_./-]+)?@[0-9a-f]{40}$/
const SECRET_OR_TOKEN_PATTERN = /\bsecrets\s*(?:\.|\[)|\bNODE_AUTH_TOKEN\b|\bNPM_TOKEN\b|\bNPM_CONFIG__AUTHTOKEN\b|_authToken|\bregistry-url\b/i
const ALLOWED_PERMISSIONS: Record<string, readonly string[]> = {
  contents: ['none', 'read'],
  'id-token': ['none', 'write'],
}

type YamlValue = string | number | boolean | null | YamlValue[] | YamlObject
interface YamlObject {
  [key: string]: YamlValue
}

interface ParsedLine {
  indent: number
  text: string
  raw: string
}

function isYamlObject(value: YamlValue | undefined): value is YamlObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stripInlineComment(line: string): string {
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
      return line.slice(0, i).trimEnd()
    }
  }
  return line.trimEnd()
}

function splitTopLevel(input: string, separator: string): string[] {
  const parts: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let depth = 0
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]
    if (quote) {
      current += ch
      if (ch === '\\' && quote === '"' && i + 1 < input.length) {
        current += input[i + 1]
        i += 1
        continue
      }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      continue
    }
    if (ch === '[' || ch === '{') depth += 1
    else if (ch === ']' || ch === '}') depth -= 1
    if (ch === separator && depth === 0) {
      parts.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  if (current.trim().length > 0) parts.push(current.trim())
  return parts
}

function parseScalar(raw: string): YamlValue {
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed === 'null' || trimmed === '~') return null
  if (trimmed === 'true') return true
  if (trimmed === 'false') return false
  if (trimmed === '{}') return {}
  if (trimmed === '[]') return []
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1).trim()
    return inner === '' ? [] : splitTopLevel(inner, ',').map(parseScalar)
  }
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    const inner = trimmed.slice(1, -1).trim()
    const obj: YamlObject = {}
    if (inner === '') return obj
    for (const pair of splitTopLevel(inner, ',')) {
      const colon = findKeySeparator(pair)
      if (colon === -1) throw new Error(`Invalid inline mapping entry: ${pair}`)
      const key = unquoteKey(pair.slice(0, colon).trim())
      obj[key] = parseScalar(pair.slice(colon + 1))
    }
    return obj
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replaceAll("''", "'")
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return JSON.parse(trimmed) as string
  }
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed)
  return trimmed
}

function unquoteKey(raw: string): string {
  if ((raw.startsWith("'") && raw.endsWith("'")) || (raw.startsWith('"') && raw.endsWith('"'))) {
    return String(parseScalar(raw))
  }
  return raw
}

function findKeySeparator(text: string): number {
  let quote: '"' | "'" | null = null
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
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
    if (ch === ':' && (i + 1 === text.length || text[i + 1] === ' ')) {
      return i
    }
  }
  return -1
}

function parseYaml(source: string): YamlObject {
  const rawLines = source.replaceAll('\r\n', '\n').split('\n')
  const lines: ParsedLine[] = rawLines.map((raw) => {
    const trimmedLeft = raw.trimStart()
    const indent = raw.length - trimmedLeft.length
    return { indent, text: stripInlineComment(trimmedLeft), raw }
  })

  let index = 0

  function skipIgnored(): void {
    while (index < lines.length && lines[index].text.trim() === '') {
      index += 1
    }
  }

  function readBlockScalar(parentIndent: number, indicator: string): string {
    const folded = indicator.startsWith('>')
    const chomp = indicator.endsWith('-') ? 'strip' : indicator.endsWith('+') ? 'keep' : 'clip'
    const collected: string[] = []
    let blockIndent: number | null = null
    while (index < lines.length) {
      const line = lines[index]
      if (line.raw.trim() === '') {
        collected.push('')
        index += 1
        continue
      }
      if (line.indent <= parentIndent) break
      if (blockIndent === null) blockIndent = line.indent
      collected.push(line.raw.slice(Math.min(blockIndent, line.raw.length)))
      index += 1
    }
    const joined = folded ? collected.join(' ') : collected.join('\n')
    if (chomp === 'strip') return joined.replace(/\n+$/, '')
    if (chomp === 'keep') return `${joined}\n`
    return `${joined.replace(/\n+$/, '')}\n`
  }

  function parseNode(expectedIndent: number): YamlValue {
    skipIgnored()
    if (index >= lines.length || lines[index].indent < expectedIndent) return null
    if (lines[index].text === '-' || lines[index].text.startsWith('- ')) {
      return parseSequence(lines[index].indent)
    }
    return parseMapping(lines[index].indent)
  }

  function parseSequence(seqIndent: number): YamlValue[] {
    const items: YamlValue[] = []
    while (true) {
      skipIgnored()
      if (index >= lines.length) break
      const line = lines[index]
      if (line.indent !== seqIndent) break
      if (line.text !== '-' && !line.text.startsWith('- ')) break
      const rest = line.text === '-' ? '' : line.text.slice(2)
      index += 1
      if (rest === '') {
        items.push(parseNode(seqIndent + 1))
        continue
      }
      const colon = findKeySeparator(rest)
      if (colon === -1) {
        items.push(parseScalar(rest))
        continue
      }
      const itemIndent = seqIndent + 2
      const obj: YamlObject = {}
      assignEntry(obj, rest, itemIndent)
      mergeMapping(obj, itemIndent)
      items.push(obj)
    }
    return items
  }

  function assignEntry(target: YamlObject, text: string, entryIndent: number): void {
    const colon = findKeySeparator(text)
    if (colon === -1) throw new Error(`Expected mapping entry, got: ${text}`)
    const key = unquoteKey(text.slice(0, colon).trim())
    const rest = text.slice(colon + 1).trim()
    if (rest === '') {
      skipIgnored()
      if (index < lines.length && lines[index].indent > entryIndent) {
        target[key] = parseNode(lines[index].indent)
      } else {
        target[key] = null
      }
      return
    }
    if (/^[|>][+-]?$/.test(rest)) {
      target[key] = readBlockScalar(entryIndent, rest)
      return
    }
    target[key] = parseScalar(rest)
  }

  function mergeMapping(target: YamlObject, mapIndent: number): void {
    while (true) {
      skipIgnored()
      if (index >= lines.length) break
      const line = lines[index]
      if (line.indent !== mapIndent) break
      if (line.text === '-' || line.text.startsWith('- ')) break
      index += 1
      assignEntry(target, line.text, mapIndent)
    }
  }

  function parseMapping(mapIndent: number): YamlObject {
    const target: YamlObject = {}
    mergeMapping(target, mapIndent)
    return target
  }

  const parsed = parseNode(0)
  if (!isYamlObject(parsed)) throw new Error('Workflow root must be a YAML mapping')
  return parsed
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

function validateStep(step: YamlValue, stepIndex: number, violations: string[]): void {
  if (!isYamlObject(step)) {
    violations.push(`step[${stepIndex}]: step must be a mapping`)
    return
  }
  if (typeof step.uses === 'string') {
    if (!SHA_PINNED_ACTION.test(step.uses)) {
      violations.push(`step[${stepIndex}]: action "${step.uses}" must be pinned to a 40-char commit SHA`)
    }
    if (step.uses.startsWith('actions/cache@')) {
      violations.push(`step[${stepIndex}]: dependency cache action is forbidden`)
    }
    if (step.uses.startsWith('actions/setup-node@')) {
      const withConfig = isYamlObject(step.with) ? step.with : {}
      if (String(withConfig['node-version']) !== '24') {
        violations.push(`step[${stepIndex}]: setup-node must use node-version 24`)
      }
      for (const forbidden of ['cache', 'cache-dependency-path', 'registry-url', 'token'] as const) {
        if (forbidden in withConfig) {
          violations.push(`step[${stepIndex}]: setup-node must not set "${forbidden}"`)
        }
      }
    }
  }
  if (typeof step.run === 'string' && step.run.includes('${{')) {
    violations.push(`step[${stepIndex}]: run script must not interpolate \${{ }} directly; pass values via env`)
  }
}

function validateReleaseWorkflow(source: string): string[] {
  const violations: string[] = []
  const secretMatch = SECRET_OR_TOKEN_PATTERN.exec(source)
  if (secretMatch) {
    violations.push(`secrets: forbidden reference "${secretMatch[0]}" found in workflow`)
  }

  let doc: YamlObject
  try {
    doc = parseYaml(source)
  } catch (error) {
    return [`yaml: ${error instanceof Error ? error.message : String(error)}`]
  }

  validateTrigger(doc.on, violations)

  const concurrency = doc.concurrency
  if (!isYamlObject(concurrency) || typeof concurrency.group !== 'string' || concurrency.group.trim() === '') {
    violations.push('concurrency: top-level concurrency group is required')
  } else if (concurrency['cancel-in-progress'] !== false) {
    violations.push('concurrency: cancel-in-progress must be false so publish runs never cancel each other')
  }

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
  if ('uses' in job) {
    violations.push(`job ${jobName}: publish must sit in release.yml, not a reusable workflow`)
  }
  if (job['runs-on'] !== 'ubuntu-24.04') {
    violations.push(`job ${jobName}: runs-on must be ubuntu-24.04`)
  }
  const envName = typeof job.environment === 'string'
    ? job.environment
    : isYamlObject(job.environment) && typeof job.environment.name === 'string'
      ? job.environment.name
      : null
  if (envName !== 'npm-publish') {
    violations.push(`job ${jobName}: environment must be npm-publish, got ${String(envName)}`)
  }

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
    || !guardPattern
    || !guardPattern.test(firstStep.run)
    || !/\bexit\s+1\b/.test(firstStep.run)
  ) {
    violations.push('branch-guard: first step must unconditionally fail unless github.ref is refs/heads/stable')
  }

  job.steps.forEach((step, idx) => validateStep(step, idx, violations))

  const stepObjects = job.steps.filter(isYamlObject)
  const hasNode24 = stepObjects.some(
    (step) => typeof step.uses === 'string' && step.uses.startsWith('actions/setup-node@'),
  )
  if (!hasNode24) violations.push('node: workflow must set up Node 24')

  const hasNpmVersionCheck = stepObjects.some(
    (step) => typeof step.run === 'string' && step.run.includes('npm --version') && step.run.includes('11.5.1'),
  )
  if (!hasNpmVersionCheck) violations.push('npm: workflow must assert npm >= 11.5.1')

  const oidcStep = stepObjects.find(
    (step) => typeof step.run === 'string' && step.run.includes('/-/npm/v1/oidc/token/exchange/package/'),
  )
  if (
    !oidcStep
    || typeof oidcStep.run !== 'string'
    || !oidcStep.run.includes('npm:registry.npmjs.org')
    || !oidcStep.run.includes('201')
  ) {
    violations.push('preflight: workflow must verify registry presence and OIDC token exchange HTTP 201')
  }

  const packIdx = stepObjects.findIndex(
    (step) => typeof step.run === 'string' && step.run.includes('npm run test:pack-install -- --npm12 --artifact-dir'),
  )
  const publishIdx = stepObjects.findIndex(
    (step) => typeof step.run === 'string'
      && step.run.includes('npm publish "$tarball" --access public --tag latest')
      && step.run.includes('--dry-run'),
  )
  const uploadIdx = stepObjects.findIndex(
    (step) => typeof step.uses === 'string' && step.uses.startsWith('actions/upload-artifact@'),
  )

  if (packIdx === -1) violations.push('pack: workflow must run test:pack-install -- --npm12 --artifact-dir')
  if (publishIdx === -1) violations.push('publish: workflow must run npm publish for publish and dry-run directly')
  if (uploadIdx === -1) violations.push('artifact: workflow must upload the tested tarball artifact')
  if (packIdx !== -1 && publishIdx !== -1 && packIdx >= publishIdx) {
    violations.push('order: pack-install gate must run before npm publish')
  }
  for (const idx of [packIdx, publishIdx, uploadIdx]) {
    if (idx !== -1 && stepObjects[idx].if !== "inputs.mode == 'dry-run' || inputs.mode == 'publish'") {
      violations.push(`step[${idx}]: build/pack/publish/upload step must be gated to dry-run or publish`)
    }
  }

  return violations
}

function loadWorkflowSteps(): YamlObject[] {
  const doc = parseYaml(readFileSync(WORKFLOW_PATH, 'utf8'))
  const jobs = doc.jobs
  if (!isYamlObject(jobs) || !isYamlObject(jobs.release) || !Array.isArray(jobs.release.steps)) {
    throw new Error('Expected release job steps in release.yml')
  }
  return jobs.release.steps.filter(isYamlObject)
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
  const workflowText = readFileSync(WORKFLOW_PATH, 'utf8')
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

  it('validates .github/workflows/release.yml with zero security or contract violations', () => {
    expect(validateReleaseWorkflow(workflowText)).toEqual([])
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
})
