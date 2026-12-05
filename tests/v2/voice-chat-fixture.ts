import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'
import sharp from 'sharp'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { afterAll, afterEach, beforeAll } from 'vitest'
import { getApiKey } from '../../server/src/api-key.js'
import { FFMPEG } from '../../server/src/ffmpeg.js'
import { testBudget } from '../../server/src/test-budget.js'
import { availablePort, resultValue, startProcess, stopProcess, waitForHttp } from './e2e-harness'
import type { StartedProcess } from './e2e-harness'
import { browserPreviewArgs } from './browser-preview.js'

const execFileAsync = promisify(execFile)
export const voiceMode = process.env.VIDEOBOOK_VOICE_TEST_MODE === 'xai' ? 'xai' : process.env.VIDEOBOOK_VOICE_TEST_MODE === 'openai' ? 'openai' : 'auto'
export const benchmarkTurns = Math.max(1, Number(process.env.VIDEOBOOK_VOICE_BENCHMARK_TURNS ?? 1))
export const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
export const MCP_ROUNDTRIP_MS = testBudget(15_000)

const PROVIDER_OPTION: Record<string, string> = { auto: 'Auto', openai: 'OpenAI', xai: 'xAI' }

export function voiceBrowserFixture(mode: 'offline' | 'live' | 'fallback') {
  const openAi = mode === 'live' && process.env.VIDEOBOOK_VOICE_TEST_OPENAI_UNAVAILABLE !== '1' ? getApiKey('OPENAI_API_KEY') : null
  const xai = mode !== 'offline' ? getApiKey('XAI_API_KEY') : null
  if ((mode === 'fallback' || (mode === 'live' && voiceMode === 'xai')) && !xai) throw new Error('The xAI voice check requires XAI_API_KEY')
  if (mode === 'live' && voiceMode === 'openai' && !openAi) throw new Error('The OpenAI voice check requires OPENAI_API_KEY')
  if (mode === 'live' && !openAi && !xai) throw new Error('Live voice checks require OPENAI_API_KEY or XAI_API_KEY')

  let root: string
  let appUrl: string
  let serverUrl: string
  let browser: Browser
  let page: Page
  let client: Client
  let bookId: string
  const children: StartedProcess[] = []

  function voiceProviderPicker() {
    return page.getByLabel('Voice provider', { exact: true })
  }

  async function assistantAfterLastUser(): Promise<boolean> {
    return page.evaluate(() => {
      const bubbles = [...document.querySelectorAll('.voice-captions p[data-role]')]
      let lastUser = -1
      bubbles.forEach((bubble, index) => { if (bubble.getAttribute('data-role') === 'user') lastUser = index })
      return bubbles.slice(lastUser + 1).some(bubble => bubble.getAttribute('data-role') === 'assistant')
    })
  }

  function activationTimelineProof() {
    return page.evaluate(() => {
      const marks = performance.getEntriesByName('videobook-voice').map(entry => ({ at: entry.startTime, stage: (entry as PerformanceMark).detail.stage as string }))
      const activation = marks.find(mark => mark.stage === 'activation-audio')
      const stop = marks.find(mark => mark.stage === 'speech-stop')
      return { hasActivation: Boolean(activation), beforeSpeechStop: Boolean(activation && stop && activation.at < stop.at) }
    })
  }

  async function selectVoiceProvider(mode: string) {
    await voiceProviderPicker().click()
    await page.getByRole('menuitemradio', { name: PROVIDER_OPTION[mode], exact: true }).click()
  }

  async function checkedVoiceProvider(): Promise<string> {
    await voiceProviderPicker().click()
    const checked = await page.getByRole('menuitemradio', { checked: true }).last().getAttribute('aria-label')
    await page.keyboard.press('Escape')
    return checked ?? ''
  }

  async function useRecording(name: string, leadingSilenceMs = 4000) {
    const speechPath = join(root, `${name}-microphone.wav`)
    await execFileAsync(FFMPEG, ['-y', '-i', resolve(`tests/fixtures/voice/${name}.wav`), '-af', `adelay=${leadingSilenceMs}:all=1,apad=pad_dur=60`, '-ar', '48000', '-ac', '1', speechPath])
    await openMicrophone(speechPath)
  }

  async function openMicrophone(speechPath?: string) {
    await browser?.close()
    browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || (mode === 'offline' ? 'chromium' : 'chrome'), args: ['--use-fake-device-for-media-stream', ...(speechPath ? [`--use-file-for-fake-audio-capture=${speechPath}`] : [])] })
    page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, permissions: ['microphone'] })
    await page.goto(appUrl, { waitUntil: 'domcontentloaded', timeout: testBudget(60_000) })
    await page.getByRole('button', { name: 'Start voice conversation', disabled: false }).waitFor({ state: 'visible', timeout: testBudget(30_000) })
    await selectVoiceProvider(mode === 'offline' || mode === 'fallback' ? 'auto' : voiceMode)
  }

  async function ensureImage() {
    const notebooks = resultValue(await client.callTool({ name: 'list_notebooks', arguments: { book_id: bookId } })) as Array<{ id: string; cells: Array<{ id: string; slot: { row: number; column: number } }> }>
    const existing = notebooks[0]!.cells.find(cell => cell.slot.row === 0 && cell.slot.column === 0)
    if (existing) return existing.id
    const image = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#39895a' } }).png().toBuffer()
    const uploaded = resultValue(await client.callTool({ name: 'upload_file', arguments: { book_id: bookId, filename: 'voice-image.png', data: image.toString('base64') } })) as { assetId: string }
    const cell = resultValue(await client.callTool({ name: 'create_notebook_cell', arguments: { book_id: bookId, notebook_id: notebooks[0]!.id, cell: { type: 'image', slot: { row: 0, column: 0 }, label: 'voice image', output_artifact_id: uploaded.assetId } } })) as { id: string }
    return cell.id
  }

  async function openBenchmarkMicrophone() {
    const speechPath = join(root, 'microphone.wav')
    if (benchmarkTurns > 1) {
      const sources = ['ready', 'colors', 'storyboard', 'moon']
      const filters = sources.map((_, index) => `[${index}:a]apad=pad_dur=6[a${index}]`).join(';')
      await execFileAsync(FFMPEG, ['-y', ...sources.flatMap(name => ['-i', resolve(`tests/fixtures/voice/${name}.wav`)]), '-filter_complex', `${filters};[a0][a1][a2][a3]concat=n=4:v=0:a=1,adelay=4000:all=1[out]`, '-map', '[out]', '-ar', '48000', '-ac', '1', speechPath])
    } else await execFileAsync(FFMPEG, ['-y', '-i', resolve('tests/fixtures/voice/ready.wav'), '-af', 'adelay=4000:all=1,apad=pad_dur=7', '-ar', '48000', '-ac', '1', speechPath])
    await openMicrophone(speechPath)
  }

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'videobook-voice-ui-'))
    await mkdir('test-results/voice', { recursive: true })
    const serverPort = await availablePort()
    serverUrl = `http://127.0.0.1:${serverPort}`
    const server = startProcess(['--import', 'tsx', 'server/src/index.ts'], {
      ...process.env, OPENAI_API_KEY: openAi ?? '', XAI_API_KEY: xai ?? '', PORT: String(serverPort),
      VIDEOBOOK_ENV_PATH: join(root, 'empty.env'), VIDEOBOOK_LIBRARY_DIR: join(root, 'books'),
      VIDEOBOOK_APP_STATE_PATH: join(root, 'app-state.json'),
    })
    children.push(server)
    await waitForHttp(`${serverUrl}/healthz`, server, 200)
    client = new Client({ name: 'voice-browser-test', version: '1' }, { capabilities: {}, supportedProtocolVersions: ['2026-07-28'], versionNegotiation: { mode: { pin: '2026-07-28' } } })
    await client.connect(new StreamableHTTPClientTransport(new URL(`${serverUrl}/mcp`)))
    bookId = (resultValue(await client.callTool({ name: 'create_book', arguments: { name: 'voice-comms' } })) as { bookId: string }).bookId
    const appPort = await availablePort()
    appUrl = `http://127.0.0.1:${appPort}`
    const uiArgs = mode === 'offline' ? await browserPreviewArgs(appPort)
      : ['node_modules/vite/bin/vite.js', ...(process.env.VIDEOBOOK_VOICE_TEST_PREVIEW === '1' ? ['preview'] : []), '--host', '127.0.0.1', '--port', String(appPort), '--strictPort']
    const vite = startProcess(uiArgs, {
      ...process.env, VIDEOBOOK_SERVER_URL: serverUrl, VIDEOBOOK_VITE_CACHE_DIR: join(root, 'vite-cache'), VIDEOBOOK_VITE_HMR: '0',
    })
    children.push(vite)
    await waitForHttp(appUrl, vite, 200)
    if (mode === 'offline') {
      await openMicrophone()
    }
  }, testBudget(150_000))

  afterAll(async () => {
    if (page && !page.isClosed() && await page.getByLabel('Stop voice conversation').count()) await page.getByLabel('Stop voice conversation').click().catch(() => undefined)
    await browser?.close()
    await client?.close()
    for (const child of children.reverse()) await stopProcess(child)
    if (root) await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }, testBudget(60_000))

  afterEach(async ({ task }) => {
    if (task.result?.state !== 'fail' || !page || page.isClosed()) return
    const name = task.name.replaceAll(/[^a-z0-9]+/giu, '-').slice(0, 100)
    await page.screenshot({ path: `test-results/voice/failure-${name}.png` })
    await writeFile(`test-results/voice/failure-${name}.txt`, await page.locator('body').innerText())
    await writeFile(`test-results/voice/failure-${name}-timing.json`, JSON.stringify(await page.evaluate(() => performance.getEntriesByName('videobook-voice').map(entry => ({ at: entry.startTime, ...(entry as PerformanceMark).detail }))), null, 2))
  })

  return {
    get page() { return page },
    get client() { return client },
    get bookId() { return bookId },
    get appUrl() { return appUrl },
    get serverUrl() { return serverUrl },
    get serverOutput() { return children.flatMap(child => child.output).join('') },
    assistantAfterLastUser, activationTimelineProof, selectVoiceProvider, checkedVoiceProvider,
    useRecording, openBenchmarkMicrophone, ensureImage,
  }
}
