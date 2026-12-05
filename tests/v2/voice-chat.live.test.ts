import { describe, expect, it } from 'vitest'
import { testBudget } from '../../server/src/test-budget.js'
import { writeFile } from 'node:fs/promises'
import { WebSocket } from 'ws'
import { once } from 'node:events'
import { summarizeVoiceMarks } from '../../src/videobook/voice-timeline'
import { resultValue } from './e2e-harness'
import { MCP_ROUNDTRIP_MS, benchmarkTurns, delay, voiceBrowserFixture, voiceMode } from './voice-chat-fixture'

describe('voice chat with live providers', () => {
  const voice = voiceBrowserFixture('live')
  const { activationTimelineProof, assistantAfterLastUser, ensureImage, openBenchmarkMicrophone, selectVoiceProvider, useRecording } = voice

  it('captures real microphone audio, decodes a spoken response, captions and history, then stops', async () => {
    await openBenchmarkMicrophone()
    const { page, client, bookId } = voice
    await page.evaluate(() => performance.clearMarks('videobook-voice'))
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const negotiation = page.waitForResponse(response => response.url().endsWith('/api/voice') && response.request().method() === 'POST')
    await page.getByLabel('Start voice conversation').click()
    await page.getByLabel('Videobook command input').fill('Keep this typed draft')
    const response = await negotiation
    const sent = response.request().postDataJSON() as { mode?: string; sampleRate?: number; bookId?: string; notebookId?: string; sdp?: string }
    expect(sent.sampleRate).toBe(48_000)
    expect(response.status(), JSON.stringify({ mode: sent.mode, sampleRate: sent.sampleRate, bookId: sent.bookId, notebookId: sent.notebookId, sdpLength: sent.sdp?.length, sdpPrefix: sent.sdp?.slice(0, 8) })).toBe(201)
    const connected = await response.json() as { provider: string; fallbackReason?: string }
    if (voiceMode !== 'auto') expect(connected.provider).toBe(voiceMode)
    if (voiceMode === 'auto' && connected.provider === 'xai') {
      expect(connected.fallbackReason).toBeTruthy()
      await page.locator('.voice-fallback').waitFor({ state: 'visible' })
    } else expect(connected.fallbackReason).toBeUndefined()
    await expect.poll(() => page.locator('.composer-mode-switch').innerText(), { timeout: MCP_ROUNDTRIP_MS }).toContain(connected.provider === 'xai' ? 'xAI' : 'OpenAI')
    await expect.poll(async () => await page.locator('.voice-captions p[data-role="assistant"] .composer-history-text').first().textContent(), { timeout: testBudget(15_000) }).toBe('Voice Chat Activated')
    await expect.poll(assistantAfterLastUser, { timeout: testBudget(35_000) }).toBe(true)
    await expect.poll(async () => (await activationTimelineProof()).beforeSpeechStop, { timeout: testBudget(15_000) }).toBe(true)
    const timing = () => page.evaluate(() => performance.getEntriesByName('videobook-voice').map(entry => ({ at: entry.startTime, ...((entry as PerformanceMark).detail as { stage: string; model?: string; role?: string; microphoneSignalEndedAt?: number }) })))
    try {
      await expect.poll(async () => (await timing()).filter(entry => entry.stage === 'first-audio').length, { timeout: testBudget(benchmarkTurns * 15_000 + 20_000) }).toBeGreaterThanOrEqual(benchmarkTurns)
    } finally {
      await writeFile('test-results/voice/live-debug.json', JSON.stringify({ timing: await timing(), text: await page.locator('.command-composer').innerText() }, null, 2))
      await page.screenshot({ path: 'test-results/voice/live-debug.png' })
    }
    expect(await page.getByLabel('Videobook command input').innerText()).toBe('Keep this typed draft')
    const history = resultValue(await client.callTool({ name: 'list_prompt_history', arguments: { book_id: bookId, surface: 'chat' } }))
    expect(JSON.stringify(history).toLowerCase()).toContain('ready')
    expect(JSON.stringify(history).toLowerCase()).not.toContain('voice chat activated')
    await page.screenshot({ path: 'test-results/voice/live.png' })
    await writeFile('test-results/voice/live-timing.json', JSON.stringify(await timing(), null, 2))
    const marks = await timing()
    const summary = summarizeVoiceMarks(marks)
    expect(summary.connectionSetupMs).toBeGreaterThan(0)
    expect(summary.permissionWaitMs).toBeGreaterThanOrEqual(0)
    expect(summary.utteranceEndToDecodedAudioMs.length).toBeGreaterThan(0)
    const finals = await page.locator('.voice-captions p[data-role="assistant"][data-final="true"] .composer-history-text').allTextContents()
    const replies = finals.map(text => text.trim()).filter(text => text && text !== 'Voice Chat Activated')
    expect(replies.length).toBeGreaterThan(0)
    for (const reply of replies) {
      expect(reply.split(/\s+/u).length).toBeLessThanOrEqual(20)
      expect(reply.toLowerCase()).not.toMatch(/\b(sorry|apologi[sz]e|sure,|got it|let me|as an ai)\b/u)
    }
    expect(marks.some(mark => mark.stage === 'media-ready')).toBe(true)
    expect(marks.some(mark => mark.stage === 'turn-detection')).toBe(true)
    expect(marks.some(mark => mark.stage === 'connection-setup')).toBe(true)
    expect(marks.some(mark => mark.stage === 'utterance-end-to-decoded-audio')).toBe(true)
    const latencies: number[] = []
    const microphoneLatencies: number[] = []
    const firstCaptionLatencies: number[] = []
    const finalCaptionLatencies: number[] = []
    let speechStop: number | null = null
    let microphoneEnd: number | null = null
    let captionTurn: number | null = null
    for (const mark of marks) {
      if (mark.stage === 'speech-stop') { speechStop = mark.at; captionTurn = mark.at; microphoneEnd = mark.microphoneSignalEndedAt ?? null }
      if (mark.role === 'assistant' && captionTurn !== null) {
        if (mark.stage === 'caption-first') firstCaptionLatencies.push(mark.at - captionTurn)
        if (mark.stage === 'caption-final') { finalCaptionLatencies.push(mark.at - captionTurn); captionTurn = null }
      }
      if (mark.stage === 'first-audio' && speechStop !== null) {
        latencies.push(mark.at - speechStop)
        if (microphoneEnd) microphoneLatencies.push(mark.at - microphoneEnd)
        speechStop = null
      }
    }
    const sorted = [...latencies].sort((a, b) => a - b)
    const distribution = (values: number[]) => {
      const ordered = [...values].sort((a, b) => a - b)
      return { samples: values.length, p50Ms: ordered[Math.floor(ordered.length * .5)], p95Ms: ordered[Math.min(ordered.length - 1, Math.ceil(ordered.length * .95) - 1)] }
    }
    const model = marks.find(mark => mark.model)?.model ?? 'unknown'
    const report = {
      model, measuredAt: new Date().toISOString(), browser: page.context().browser()!.version(),
      transport: `${model.startsWith('grok-') ? 'PCM over local WebSocket and HTTP stream' : 'WebRTC'} through local Videobook server; unthrottled connection; synthesized microphone recordings`,
      vad: { type: 'server_vad', threshold: .5, silenceMs: 350, prefixMs: 300 }, reasoning: model.startsWith('grok-') ? 'none' : 'minimal',
      sampleCount: latencies.length, p50Ms: sorted[Math.floor(sorted.length * .5)], p95Ms: sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * .95) - 1)],
      connectMs: marks.find(mark => mark.stage === 'connected')!.at - marks.find(mark => mark.stage === 'connect-start')!.at,
      connectionSetupMs: summary.connectionSetupMs,
      permissionWaitMs: summary.permissionWaitMs,
      utteranceEndToDecodedAudio: summary.utteranceEndToDecodedAudio,
      microphoneToAudio: distribution(microphoneLatencies), firstCaption: distribution(firstCaptionLatencies), finalCaption: distribution(finalCaptionLatencies),
      latenciesMs: latencies, microphoneLatenciesMs: microphoneLatencies, marks,
    }
    await writeFile(`test-results/voice/benchmark-${model}-${benchmarkTurns}turns.json`, JSON.stringify(report, null, 2))
    await page.getByLabel('Stop voice conversation').click()
    await expect.poll(() => page.getByLabel('Start voice conversation').getAttribute('aria-pressed')).toBe('false')
    expect((await timing()).some(entry => entry.stage === 'stopped')).toBe(true)
    const output = voice.serverOutput
    expect(output).not.toContain('Unhandled')
  })

  it('routes a spoken mutation through Apply, preserves the draft and speaks the actual outcome', async () => {
    await ensureImage()
    await useRecording('rename')
    const { page, client, bookId, appUrl, serverUrl } = voice
    const chatCalls: unknown[] = []
    page.on('request', request => {
      if (!request.url().endsWith('/mcp') || request.method() !== 'POST') return
      const value = request.postDataJSON() as { params?: { name?: string } }
      if (value.params?.name === 'chat') chatCalls.push(value)
    })
    const input = page.getByLabel('Videobook command input')
    const negotiated = page.waitForResponse(response => response.url().endsWith('/api/voice') && response.request().method() === 'POST')
    await page.getByLabel('Start voice conversation').click()
    await input.fill('Keep my unfinished @a1 note')
    const session = await (await negotiated).json() as { id: string; token: string; provider: string }
    expect((await page.request.get(`${serverUrl}/api/voice/${session.id}/events`, { headers: { Authorization: 'Bearer wrong-owner' } })).status()).toBe(404)
    expect((await page.request.delete(`${serverUrl}/api/voice/${session.id}`, { headers: { Authorization: 'Bearer wrong-owner' } })).status()).toBe(404)
    expect((await page.request.post(`${serverUrl}/api/voice/${session.id}/outcome`, { headers: { Authorization: `Bearer ${session.token}` }, data: { callId: 'unknown-action', outcome: { status: 'completed', message: 'Unknown action' } } })).status()).toBe(409)
    await page.locator('.confirm-sheet').waitFor({ state: 'visible', timeout: testBudget(45_000) })
    if (session.provider === 'xai') {
      for (const token of ['x'.repeat(64), session.token]) {
        const socket = new WebSocket(`${serverUrl.replace('http:', 'ws:')}/api/voice/${session.id}/audio`, { origin: appUrl })
        const closed = once(socket, 'close')
        await once(socket, 'open')
        socket.send(JSON.stringify({ type: 'authenticate', token }))
        expect((await closed)[0]).toBe(1008)
      }
      expect(await page.getByLabel('Stop voice conversation').count()).toBe(1)
    }
    expect(await input.textContent()).toBe('Keep my unfinished @a1 note')
    expect(chatCalls).toHaveLength(0)
    const before = resultValue(await client.callTool({ name: 'list_assets', arguments: { book_id: bookId } }))
    expect(JSON.stringify(before)).not.toContain('"label":"cover"')
    await page.screenshot({ path: 'test-results/voice/review.png' })
    const reviewMarks = await page.evaluate(() => performance.getEntriesByName('videobook-voice').map(entry => ({ at: entry.startTime, ...((entry as PerformanceMark).detail as { stage: string }) })))
    const review = reviewMarks.find(mark => mark.stage === 'action-review')
    const stop = reviewMarks.find(mark => mark.stage === 'speech-stop')
    await writeFile('test-results/voice/review-timing.json', JSON.stringify({ detectedTurnToReviewMs: review && stop ? review.at - stop.at : null }, null, 2))
    const completion = page.waitForResponse(response => response.url().endsWith(`/api/voice/${session.id}/outcome`) && (response.request().postDataJSON() as { outcome?: { status?: string } }).outcome?.status === 'completed')
    await page.locator('.dock-primary').click()
    expect((await completion).status()).toBe(204)
    await expect.poll(async () => JSON.stringify(resultValue(await client.callTool({ name: 'list_assets', arguments: { book_id: bookId } }))), { timeout: testBudget(15_000) }).toContain('cover')
    expect(await input.textContent()).toBe('Keep my unfinished @a1 note')
    expect(chatCalls).toHaveLength(1)
    await expect.poll(() => page.locator('.voice-captions').textContent(), { timeout: testBudget(20_000) }).toMatch(/renamed|updated|changed|labeled|labelled|done/i)
    const captionText = await page.locator('.voice-captions').textContent()
    expect(await page.locator('.confirm-sheet').count()).toBe(0)
    expect(await page.locator('.voice-captions').textContent()).toBe(captionText)
    await page.getByLabel('Stop voice conversation').click()
  })

  it('applies the review on screen when the speaker approves it, without touching the draft', async () => {
    await ensureImage()
    await useRecording('review')
    const { page } = voice
    const input = page.getByLabel('Videobook command input')
    const negotiated = page.waitForResponse(response => response.url().endsWith('/api/voice') && response.request().method() === 'POST')
    await page.getByLabel('Start voice conversation').click()
    await input.fill('Retain this @a1 draft')
    const session = await (await negotiated).json() as { id: string }
    await page.locator('.confirm-sheet').waitFor({ state: 'visible', timeout: testBudget(45_000) })
    // The recording asks for the rename, waits, then says "Yes, apply that
    // change". Approval reaches the same command the on-screen button runs.
    const applied = page.waitForResponse(response => response.url().endsWith(`/api/voice/${session.id}/outcome`)
      && ['completed', 'queued'].includes((response.request().postDataJSON() as { outcome?: { status?: string } }).outcome?.status ?? ''), { timeout: testBudget(60_000) })
    await expect.poll(() => page.locator('.voice-captions').innerText(), { timeout: testBudget(40_000) }).toMatch(/yes.*apply/i)
    expect((await applied).status()).toBe(204)
    await page.locator('.confirm-sheet').waitFor({ state: 'hidden', timeout: testBudget(20_000) })
    // The review clearing hands the mic back: the phase must leave 'review'
    // instead of parking there or dropping the session.
    await expect.poll(
      () => page.locator('.command-composer').getAttribute('data-voice-phase'),
      { timeout: testBudget(20_000) },
    ).not.toBe('review')
    expect(await page.locator('.command-composer').getAttribute('data-voice-phase')).not.toBe('off')
    expect(await input.textContent()).toBe('Retain this @a1 draft')
    await expect.poll(() => page.locator('.voice-captions p[data-role="assistant"]').last().innerText(), { timeout: testBudget(20_000) }).toMatch(/renamed|updated|changed|labeled|labelled|applied|done/i)
    await page.getByLabel('Stop voice conversation').click()
  })

  it('reads real assets and auto-applies a spoken duplicate through the existing command route', async () => {
    await ensureImage()
    await useRecording('assets')
    const { client, bookId } = voice
    await voice.page.getByLabel('Start voice conversation').click()
    await expect.poll(() => voice.page.locator('.voice-captions p[data-role="assistant"]').last().textContent(), { timeout: testBudget(40_000) }).toMatch(/image|asset/i)
    expect(await voice.page.locator('.confirm-sheet').count()).toBe(0)
    await voice.page.getByLabel('Stop voice conversation').click()
    const before = resultValue(await client.callTool({ name: 'list_assets', arguments: { book_id: bookId } })) as { assets: unknown[] }
    await useRecording('duplicate')
    await voice.page.getByLabel('Start voice conversation').click()
    const spokenBefore = await voice.page.evaluate(() => performance.getEntriesByName('videobook-voice').filter(entry => (entry as PerformanceMark).detail.stage === 'first-audio').length)
    await expect.poll(async () => (resultValue(await client.callTool({ name: 'list_assets', arguments: { book_id: bookId } })) as { assets: unknown[] }).assets.length, { timeout: testBudget(45_000) }).toBe(before.assets.length + 1)
    expect(await voice.page.locator('.confirm-sheet').count()).toBe(0)
    await expect.poll(() => voice.page.evaluate(() => performance.getEntriesByName('videobook-voice').filter(entry => (entry as PerformanceMark).detail.stage === 'first-audio').length), { timeout: testBudget(20_000) }).toBeGreaterThan(spokenBefore)
    await voice.page.getByLabel('Stop voice conversation').click()
  })

  it('opens the normal paid generation review, keeps it reachable at every width, and retains Cancel after switching provider', async () => {
    await useRecording('generate')
    const { page, client, bookId } = voice
    const before = resultValue(await client.callTool({ name: 'list_jobs', arguments: { book_id: bookId } }))
    await page.getByLabel('Start voice conversation').click()
    await page.locator('.confirm-sheet').waitFor({ state: 'visible', timeout: testBudget(45_000) })
    expect(await page.locator('.confirm-sheet').innerText()).toMatch(/generat|cost|provider/i)
    expect(resultValue(await client.callTool({ name: 'list_jobs', arguments: { book_id: bookId } }))).toEqual(before)
    // A generation review parks until someone decides, so it is where the
    // sheet's own reachability is worth measuring.
    for (const viewport of [{ width: 320, height: 640 }, { width: 390, height: 844 }, { width: 640, height: 320 }, { width: 1440, height: 1000 }]) {
      await page.setViewportSize(viewport)
      const toggle = page.getByLabel('Stop voice conversation')
      const box = await toggle.boundingBox()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width)
      expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height)
      expect(await page.locator('.dock-primary, .dock-primary-wide').isVisible()).toBe(true)
      expect(await page.getByRole('button', { name: /Cancel/ }).first().isVisible()).toBe(true)
      expect((await page.locator('.confirm-sheet .dock-header').boundingBox())!.y).toBeGreaterThanOrEqual(0)
      const applyBox = await page.locator('.dock-primary, .dock-primary-wide').boundingBox()
      expect(applyBox!.y).toBeGreaterThanOrEqual(0)
      expect(applyBox!.y + applyBox!.height).toBeLessThanOrEqual(viewport.height)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
      await page.screenshot({ path: `test-results/voice/review-${viewport.width}.png` })
    }
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const requests: string[] = []
    page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/api/voice')) requests.push(request.url()) })
    await selectVoiceProvider(voiceMode === 'openai' ? 'xai' : 'openai')
    await expect.poll(() => page.getByLabel('Start voice conversation').getAttribute('aria-pressed')).toBe('false')
    await delay(500)
    expect(requests).toHaveLength(0)
    expect(await page.locator('.confirm-sheet').isVisible()).toBe(true)
    await page.locator('.confirm-sheet').getByRole('button', { name: /Cancel/ }).click()
    await page.locator('.confirm-sheet').waitFor({ state: 'hidden' })
    expect(resultValue(await client.callTool({ name: 'list_jobs', arguments: { book_id: bookId } }))).toEqual(before)
  })

  it('answers a spoken video request using A1 with audio and a generation review', async () => {
    await ensureImage()
    await useRecording('generate-video', 10_000)
    const { page, client, bookId } = voice
    const before = resultValue(await client.callTool({ name: 'list_jobs', arguments: { book_id: bookId } }))
    await page.getByLabel('Start voice conversation').click()
    await expect.poll(() => page.locator('.voice-captions p[data-role="user"][data-final="true"]').first().innerText(), { timeout: testBudget(30_000) }).toMatch(/Make me a video with A\s?(?:1|one)/i)
    await expect.poll(assistantAfterLastUser, { timeout: testBudget(30_000) }).toBe(true)
    await expect.poll(() => page.evaluate(() => performance.getEntriesByName('videobook-voice').filter(entry => (entry as PerformanceMark).detail.stage === 'first-audio').length), { timeout: testBudget(15_000) }).toBeGreaterThan(0)
    await page.locator('.confirm-sheet').waitFor({ state: 'visible', timeout: testBudget(30_000) })
    expect(await page.locator('.confirm-sheet').innerText()).toMatch(/generat|cost|provider/i)
    await expect.poll(() => page.locator('.voice-captions p[data-role="assistant"][data-final="true"]').last().innerText(), { timeout: testBudget(30_000) }).toMatch(/apply|review|cancel/i)
    await expect.poll(() => page.evaluate(() => {
      const marks = performance.getEntriesByName('videobook-voice') as PerformanceMark[]
      const review = marks.find(entry => entry.detail.stage === 'action-review')
      return marks.some(entry => entry.detail.stage === 'first-audio' && review && entry.startTime > review.startTime)
    }), { timeout: testBudget(15_000) }).toBe(true)
    expect(await page.locator('.confirm-sheet').innerText()).toContain('@a1')
    expect(await page.locator('.confirm-sheet .generation-slot-chip').allTextContents()).toEqual([expect.stringContaining('@a1')])
    expect(await page.locator('.confirm-sheet').innerText()).toMatch(/seedance/i)
    expect(resultValue(await client.callTool({ name: 'list_jobs', arguments: { book_id: bookId } }))).toEqual(before)
    await page.screenshot({ path: 'test-results/voice/video-request-review.png' })
    await page.locator('.confirm-sheet').getByRole('button', { name: /Cancel/ }).click()
    await page.getByLabel('Stop voice conversation').click()
  })

  it('releases capture on native permission revocation and fullscreen scope changes', async () => {
    const cellId = await ensureImage()
    await useRecording('ready')
    const { page, appUrl } = voice
    await page.getByLabel('Start voice conversation').click()
    await expect.poll(() => page.locator('.composer-mode-switch [role="status"]').innerText(), { timeout: testBudget(15_000) }).toBe('Listening')
    const devtools = await page.context().newCDPSession(page)
    const { targetInfo } = await devtools.send('Target.getTargetInfo')
    await devtools.send('Browser.setPermission', { permission: { name: 'microphone' }, setting: 'denied', origin: appUrl, browserContextId: targetInfo.browserContextId })
    await expect.poll(() => page.getByLabel('Voice activity').innerText(), { timeout: testBudget(10_000) }).toContain('Microphone disconnected')
    await devtools.send('Browser.setPermission', { permission: { name: 'microphone' }, setting: 'granted', origin: appUrl, browserContextId: targetInfo.browserContextId })
    await page.getByLabel('Start voice conversation').click()
    await page.locator(`.react-flow__node[data-id="${cellId}"]`).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Open media', exact: true }).click()
    await page.getByLabel('Close fullscreen preview').waitFor({ state: 'visible' })
    expect(await page.getByLabel('Start voice conversation').isDisabled()).toBe(true)
    await page.screenshot({ path: 'test-results/voice/fullscreen.png' })
    await page.getByLabel('Close fullscreen preview').click()
    await expect.poll(() => page.getByLabel('Start voice conversation').isEnabled(), { timeout: testBudget(30_000) }).toBe(true)
    expect(await page.getByLabel('Start voice conversation').getAttribute('aria-pressed')).toBe('false')
    await devtools.detach()
  })

  it('silences actual decoded output when the user interrupts', async () => {
    await useRecording('interrupt')
    const { page } = voice
    await page.getByLabel('Start voice conversation').click()
    const timings = () => page.evaluate(() => performance.getEntriesByName('videobook-voice').map(entry => ({ at: entry.startTime, ...((entry as PerformanceMark).detail as { stage: string }) })))
    await expect.poll(async () => (await timings()).some(mark => mark.stage === 'local-silence'), { timeout: testBudget(35_000) }).toBe(true)
    const marks = await timings()
    const barge = marks.find(mark => mark.stage === 'barge-in')!
    const silence = marks.find(mark => mark.stage === 'local-silence')!
    expect(silence.at - barge.at).toBeLessThanOrEqual(250)
    await expect.poll(() => page.locator('.voice-captions em').count(), { timeout: testBudget(10_000) }).toBeGreaterThan(0)
    await writeFile('test-results/voice/interruption.json', JSON.stringify({ delayMs: silence.at - barge.at, marks }, null, 2))
    await page.getByLabel('Stop voice conversation').click()
  })

  it('stops on offline and project changes and requires explicit restart', async () => {
    await useRecording('ready')
    const { page, client } = voice
    await page.getByLabel('Start voice conversation').click()
    await expect.poll(() => page.locator('.composer-mode-switch [role="status"]').innerText(), { timeout: testBudget(15_000) }).toBe('Listening')
    await page.context().setOffline(true)
    await page.getByLabel('Start voice conversation').waitFor({ state: 'visible' })
    await page.context().setOffline(false)
    expect(await page.getByLabel('Start voice conversation').getAttribute('aria-pressed')).toBe('false')
    resultValue(await client.callTool({ name: 'create_book', arguments: { name: 'voice-other' } }))
    await page.getByLabel('Start voice conversation').click()
    await page.locator('.brand-project-menu-toggle').click()
    await page.getByRole('menuitem', { name: /voice-other/ }).click()
    await expect.poll(() => page.getByLabel('Start voice conversation').getAttribute('aria-pressed'), { timeout: testBudget(15_000) }).toBe('false')
    expect(await page.locator('.voice-captions p[data-role]').count()).toBe(0)
    const releases = await page.evaluate(() => performance.getEntriesByName('videobook-voice').filter(entry => (entry as PerformanceMark).detail.stage === 'microphone-released').map(entry => (entry as PerformanceMark).detail.ended))
    expect(releases.length).toBeGreaterThan(0)
    expect(releases.every(Boolean)).toBe(true)
  })
})
