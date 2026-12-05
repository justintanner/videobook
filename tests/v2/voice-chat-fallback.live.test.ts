import { describe, expect, it } from 'vitest'
import { testBudget } from '../../server/src/test-budget.js'
import { delay, voiceBrowserFixture } from './voice-chat-fixture'

describe('voice chat with only xAI available', () => {
  const voice = voiceBrowserFixture('fallback')
  const { selectVoiceProvider, useRecording } = voice

  it('cancels Auto during xAI fallback without reviving capture or retaining a session', async () => {
    await useRecording('ready')
    const { page } = voice
    await selectVoiceProvider('auto')
    await page.getByLabel('Videobook command input').fill('Keep the cancelled connection draft')
    await page.evaluate(() => performance.clearMarks('videobook-voice'))
    const starts: string[] = []
    page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/api/voice')) starts.push(request.url()) })
    for (let cycle = 0; cycle < 5; cycle += 1) {
      const requested = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/api/voice'))
      await page.getByLabel('Start voice conversation').click()
      await requested
      await delay(100)
      await page.getByLabel('Stop voice conversation').click()
      await delay(300)
    }
    await delay(1000)
    expect(starts).toHaveLength(5)
    expect(await page.getByLabel('Start voice conversation').getAttribute('aria-pressed')).toBe('false')
    const releases = await page.evaluate(() => performance.getEntriesByName('videobook-voice').filter(entry => (entry as PerformanceMark).detail.stage === 'microphone-released').map(entry => (entry as PerformanceMark).detail.ended))
    expect(releases).toHaveLength(5)
    expect(releases.every(Boolean)).toBe(true)
    const negotiation = page.waitForResponse(response => response.url().endsWith('/api/voice') && response.request().method() === 'POST')
    await page.getByLabel('Start voice conversation').click()
    const response = await negotiation
    expect(response.status()).toBe(201)
    const session = await response.json() as { provider: string; fallbackReason: string }
    expect(session.provider).toBe('xai')
    expect(session.fallbackReason).toContain('OPENAI_API_KEY')
    await expect.poll(() => page.locator('.composer-mode-switch [role="status"]').innerText(), { timeout: testBudget(15_000) }).toBe('Listening')
    await page.getByLabel('Stop voice conversation').click()
    expect(await page.getByLabel('Videobook command input').textContent()).toBe('')
  })
})
