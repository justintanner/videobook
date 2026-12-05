import { describe, expect, it } from 'vitest'
import { testBudget } from '../../server/src/test-budget.js'
import { MCP_ROUNDTRIP_MS, voiceBrowserFixture } from './voice-chat-fixture'

describe('voice chat in the real browser', () => {
  const voice = voiceBrowserFixture('offline')
  const { checkedVoiceProvider, selectVoiceProvider } = voice

  it('keeps the toggle keyboard accessible and fits desktop, phone and short landscape', async () => {
    const { page } = voice
    const input = page.getByLabel('Videobook command input')
    await input.fill('Keep this typed draft')
    const toggle = page.getByLabel('Start voice conversation')
    const model = page.getByLabel('Chat model', { exact: true })
    await model.focus()
    await expect.poll(() => model.evaluate(el => el === document.activeElement)).toBe(true)
    await toggle.focus()
    await expect.poll(() => toggle.evaluate(el => el === document.activeElement)).toBe(true)
    expect(await toggle.getAttribute('aria-pressed')).toBe('false')
    expect(await page.locator('.composer-voice-line .composer-phone').getAttribute('aria-label')).toBe('Start voice conversation')
    expect(await page.locator('.composer-voice-line .composer-mode-picker').getAttribute('aria-label')).toBe('Voice provider')
    expect(await page.locator('.composer-text-line .composer-mode-picker').getAttribute('aria-label')).toBe('Chat model')
    for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }, { width: 320, height: 640 }, { width: 640, height: 320 }]) {
      await page.setViewportSize(viewport)
      const bounds = await toggle.boundingBox()
      const actions = await page.locator('.command-actions-toggle').boundingBox()
      expect(bounds).not.toBeNull()
      // The composer row sits on one tier: every cell matches the actions
      // button rather than standing 44px tall beside 32px neighbours.
      expect(bounds!.height).toBe(actions!.height)
      expect(bounds!.width).toBe(actions!.width)
      expect(bounds!.x).toBeGreaterThanOrEqual(0)
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width)
      expect(await page.getByLabel('Send command').isVisible()).toBe(true)
      expect(await page.getByLabel('Chat model').isVisible()).toBe(true)
      expect(await page.getByLabel('Send command').boundingBox()).toMatchObject({ height: actions!.height })
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(overflow).toBeLessThanOrEqual(1)
      const modelBounds = await model.boundingBox()
      expect(modelBounds!.height).toBe(actions!.height)
      expect(modelBounds!.x).toBeGreaterThanOrEqual(0)
      expect(modelBounds!.x + modelBounds!.width).toBeLessThanOrEqual(viewport.width)
      const controls = await page.locator('.command-actions-controls, .composer-voice-line, .composer-text-line').evaluateAll(elements => elements.map(element => {
        const box = element.getBoundingClientRect()
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom }
      }))
      for (const [index, box] of controls.entries()) {
        expect(box.left).toBeGreaterThanOrEqual(-1)
        expect(box.right).toBeLessThanOrEqual(viewport.width + 1)
        for (const other of controls.slice(index + 1)) expect(box.right <= other.left + 1 || other.right <= box.left + 1 || box.bottom <= other.top + 1 || other.bottom <= box.top + 1).toBe(true)
      }
      await page.screenshot({ path: `test-results/voice/off-${viewport.width}.png` })
    }
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.screenshot({ path: 'test-results/voice/off.png' })
    expect(await input.innerText()).toBe('Keep this typed draft')
  })

  it('remembers the provider selection without starting the microphone', async () => {
    const { page } = voice
    await selectVoiceProvider('xai')
    expect(await page.getByLabel('Start voice conversation').getAttribute('aria-pressed')).toBe('false')
    await page.reload()
    await expect.poll(() => page.getByLabel('Start voice conversation').isEnabled(), { timeout: testBudget(30_000) }).toBe(true)
    expect(await checkedVoiceProvider()).toBe('xAI')
    expect(await page.getByLabel('Start voice conversation').getAttribute('aria-pressed')).toBe('false')
    expect(await page.locator('.chat-voice-activity').count()).toBe(0)
    await selectVoiceProvider('auto')
  })

  it('recovers from a missing key with a cleared draft and never restarts on reload', async () => {
    const { page } = voice
    await page.getByLabel('Videobook command input').fill('Keep this typed draft')
    await page.evaluate(() => performance.clearMarks('videobook-voice'))
    for (const mode of ['openai', 'xai', 'auto']) {
      await selectVoiceProvider(mode)
      await page.getByLabel('Start voice conversation').click()
      await page.getByRole('alert').waitFor({ state: 'visible', timeout: testBudget(15_000) })
      const failure = await page.getByLabel('Voice activity').innerText()
      if (mode !== 'xai') expect(failure).toContain('OPENAI_API_KEY')
      if (mode !== 'openai') expect(failure).toContain('XAI_API_KEY')
      if (mode === 'openai') expect(failure).not.toContain('XAI_API_KEY')
      if (mode === 'xai') expect(failure).not.toContain('OPENAI_API_KEY')
    }
    const marks = await page.evaluate(() => performance.getEntriesByName('videobook-voice').map(entry => ({
      at: entry.startTime,
      ...((entry as PerformanceMark).detail as { stage: string; durationMs?: number }),
    })))
    const stages = marks.map(mark => mark.stage)
    expect(stages).toEqual(expect.arrayContaining([
      'connect-start',
      'permission-wait-start',
      'permission-wait-end',
      'session-request',
    ]))
    expect(await page.getByLabel('Videobook command input').textContent()).toBe('')
    expect(await page.getByLabel('Start voice conversation').getAttribute('aria-pressed')).toBe('false')
    await page.screenshot({ path: 'test-results/voice/error.png' })
    await page.reload()
    await page.getByLabel('Start voice conversation').waitFor({ state: 'visible' })
    expect(await page.getByLabel('Start voice conversation').getAttribute('aria-pressed')).toBe('false')
    expect(await page.locator('.chat-voice-activity').count()).toBe(0)
  })

  it('shows captions without a toggle, submitting, or losing the draft', async () => {
    const { page } = voice
    const input = page.getByLabel('Videobook command input')
    await page.getByLabel('Start voice conversation').click()
    await page.getByLabel('Voice activity').waitFor({ state: 'visible', timeout: testBudget(15_000) })
    await input.fill('Captions stay with this draft')
    const captions = page.locator('.voice-captions')
    expect(await captions.isVisible()).toBe(true)
    expect(await captions.getAttribute('id')).toBeTruthy()
    expect(await captions.innerText()).toMatch(/OPENAI_API_KEY|XAI_API_KEY/)
    await page.keyboard.press('Escape')
    await expect.poll(() => captions.isVisible()).toBe(false)
    expect(await input.innerText()).toBe('Captions stay with this draft')
    expect(await page.getByLabel('Start voice conversation').getAttribute('aria-pressed')).toBe('false')
    expect(await page.locator('.confirm-sheet').count()).toBe(0)
    await page.screenshot({ path: 'test-results/voice/captions-shown.png' })
  })

  it('keeps voice connection compact through microphone permission and rapid start/stop', async () => {
    const { page, appUrl } = voice
    const devtools = await page.context().newCDPSession(page)
    const { targetInfo } = await devtools.send('Target.getTargetInfo')
    const permission = { permission: { name: 'microphone' }, origin: appUrl, browserContextId: targetInfo.browserContextId }
    await devtools.send('Browser.setPermission', { ...permission, setting: 'granted' })
    const input = page.getByLabel('Videobook command input')
    const composer = page.locator('.command-composer')
    let releaseConnection: () => void = () => undefined
    const connectionGate = new Promise<void>(resolve => { releaseConnection = resolve })
    await page.route('**/api/voice', async route => {
      await connectionGate
      await route.continue().catch(() => undefined)
    })
    try {
      for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }, { width: 320, height: 640 }]) {
        await page.setViewportSize(viewport)
        if (await composer.getAttribute('data-dock-open') === 'true') await page.locator('[data-composer-dock-hide]').click()
        await input.fill('Previous voice draft')
        const before = await composer.boundingBox()
        const inputBefore = await input.boundingBox()
        await page.emulateMedia({ reducedMotion: 'no-preference' })
        await page.getByLabel('Start voice conversation').click()
        const provider = page.getByLabel('Voice provider', { exact: true })
        await expect.poll(() => provider.getAttribute('data-voice-phase'), { timeout: MCP_ROUNDTRIP_MS }).toBe('connecting')
        await expect.poll(() => page.locator('.composer-mode-switch [role="status"]').innerText(), { timeout: MCP_ROUNDTRIP_MS }).toBe('Connecting voice')
        expect(await composer.getAttribute('data-dock-open')).toBe('false')
        expect(await page.getByLabel('Voice activity').isVisible()).toBe(false)
        expect(await composer.boundingBox()).toEqual(before)
        expect((await input.boundingBox())?.height).toBe(inputBefore?.height)
        expect(await composer.evaluate(element => getComputedStyle(element).animationName)).toBe('none')
        const spinner = page.locator('.composer-phone .composer-phone-handset')
        expect(await spinner.evaluate(element => getComputedStyle(element).animationName)).toBe('composer-phone-ring')
        await page.screenshot({ path: `test-results/voice/connecting-${viewport.width}.png` })
        await page.emulateMedia({ reducedMotion: 'reduce' })
        expect(await spinner.evaluate(element => getComputedStyle(element).animationName)).toBe('none')
        await page.getByLabel('Stop voice conversation').click()
        expect(await input.textContent()).toBe('')
      }
    } finally {
      releaseConnection()
      await page.unroute('**/api/voice')
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
    await input.fill('Permission recovery draft')
    await devtools.send('Browser.setPermission', { permission: { name: 'microphone' }, setting: 'denied', origin: appUrl, browserContextId: targetInfo.browserContextId })
    await page.getByLabel('Start voice conversation').click()
    await expect.poll(() => page.getByLabel('Voice activity').innerText(), { timeout: testBudget(10_000) }).toContain('Microphone access is blocked')
    expect(await page.getByLabel('Videobook command input').textContent()).toBe('')
    await devtools.send('Browser.setPermission', { permission: { name: 'microphone' }, setting: 'granted', origin: appUrl, browserContextId: targetInfo.browserContextId })
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await page.getByLabel('Start voice conversation').click()
      await page.getByLabel('Stop voice conversation').click()
      expect(await page.getByLabel('Start voice conversation').getAttribute('aria-pressed')).toBe('false')
    }
    expect(await page.getByLabel('Videobook command input').textContent()).toBe('')
    await devtools.detach()
  })
})
