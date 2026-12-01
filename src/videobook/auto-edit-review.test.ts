import { describe, expect, it } from 'vitest'
import type { SegmentSource } from '../../server/src/auto-edit/plan'
import { buildAutoEditPlan, CRASH_REPLAY, DEFAULT_AUTO_EDIT_SECTIONS, withAutoEditBeat, type AutoEditAnchors, type AutoEditStyle } from '../../server/src/auto-edit/style'
import { autoEditPlanDurationSeconds, buildAutoEditSegmentRanges } from './auto-edit-preview'
import {
  autoEditAnchorRule,
  autoEditAnchorSeconds,
  autoEditTrimClip,
  autoEditTrimEdges,
  autoEditBeats,
  autoEditConnectorClip,
  autoEditCutsInItem,
  autoEditEditPercentAt,
  autoEditItemsForAnchor,
  autoEditSegmentFacts,
  autoEditSegmentLengthText,
  autoEditTicks,
  autoEditWithAnchor,
  buildAutoEditLaneItems,
  buildAutoEditTimelineLayout,
} from './auto-edit-review'

const SOURCE: SegmentSource = {
  artifactId: '0195a000-0000-7000-8000-000000000002',
  sourceHash: 'hash-review',
  fps: 30,
  frames: 300,
  width: 1080,
  height: 1920,
  hasAudio: true,
}

const ANCHORS: AutoEditAnchors = {
  hook: { start: 1.5, end: 3.5 },
  moment: { start: 6.0, peak: 6.5, end: 7.2 },
  focus: {
    start: { x: 0.35, y: 0.4 },
    peak: { x: 0.65, y: 0.6 },
    end: { x: 0.55, y: 0.5 },
  },
  keep: { start: 0.5, end: 10.0 },
  cuts: [],
}

describe('auto-edit review timeline', () => {
  const built = buildAutoEditPlan(SOURCE, ANCHORS, DEFAULT_AUTO_EDIT_SECTIONS)
  const ranges = buildAutoEditSegmentRanges(built.plan)
  const items = buildAutoEditLaneItems(ranges, built.anchors, CRASH_REPLAY)
  const blocks = buildAutoEditTimelineLayout(items)
  const total = autoEditPlanDurationSeconds(built.plan)

  it('names the blocks, calling the body after the beats the ending', () => {
    expect(items.map((item) => item.label)).toEqual(['Cold open', 'Body', 'Replay ×2', 'Push-in', 'Crash', 'Ending'])
    expect(items.map((item) => item.index)).toEqual(ranges.filter((range) => range.segment.id !== 'replay-2').map((range) => range.index))
    const replay = items[2]!
    expect(replay.ranges.map((range) => range.segment.id)).toEqual(['replay-1', 'replay-2'])
    expect([replay.lengthText, replay.sourceStartSeconds, replay.sourceEndSeconds]).toEqual(['2.40s', 6, 7.2])
  })

  it('gives every segment room for its label and keeps the blocks end to end', () => {
    expect(blocks).toHaveLength(items.length)
    expect(blocks.reduce((sum, block) => sum + block.widthPercent, 0)).toBeCloseTo(100, 6)
    for (const [index, block] of blocks.entries()) {
      expect(block.widthPercent).toBeGreaterThan(7)
      if (index > 0) expect(block.leftPercent).toBeCloseTo(blocks[index - 1]!.leftPercent + blocks[index - 1]!.widthPercent, 6)
    }
    const ending = items.findIndex((item) => item.label === 'Ending')
    expect(blocks[ending]!.widthPercent).toBeGreaterThan(ranges[ranges.length - 1]!.widthPercent)
  })

  it('fits every label at the measured lane width and shares the rest by length', () => {
    const laneWidth = 600
    const fitted = buildAutoEditTimelineLayout(items, laneWidth)
    expect(fitted.reduce((sum, block) => sum + block.widthPercent, 0)).toBeCloseTo(100, 6)
    for (const [index, block] of fitted.entries()) {
      const item = items[index]!
      const characters = Math.max(item.label.length, item.lengthText.length)
      expect((block.widthPercent / 100) * laneWidth).toBeGreaterThanOrEqual(characters * 6.8 + 18 - 1e-6)
    }
    const body = items.findIndex((item) => item.label === 'Body')
    const ending = items.findIndex((item) => item.label === 'Ending')
    expect(fitted[body]!.widthPercent).toBeGreaterThan(fitted[ending]!.widthPercent)
    const tooNarrow = buildAutoEditTimelineLayout(items, 120)
    expect(tooNarrow.reduce((sum, block) => sum + block.widthPercent, 0)).toBeCloseTo(100, 6)
    expect(autoEditSegmentLengthText(ranges.find((range) => range.label === 'Crash')!)).toBe('1.40s · ½×')
  })

  it('maps edit time onto the stretched blocks', () => {
    expect(autoEditEditPercentAt(items, blocks, 0)).toBe(0)
    expect(autoEditEditPercentAt(items, blocks, total)).toBeCloseTo(100, 6)
    for (const [index, item] of items.entries()) {
      expect(autoEditEditPercentAt(items, blocks, item.outputStartSeconds)).toBeCloseTo(blocks[index]!.leftPercent, 6)
    }
    const crash = items.findIndex((item) => item.label === 'Crash')
    const middle = (items[crash]!.outputStartSeconds + items[crash]!.outputEndSeconds) / 2
    expect(autoEditEditPercentAt(items, blocks, middle)).toBeCloseTo(blocks[crash]!.leftPercent + blocks[crash]!.widthPercent / 2, 6)
  })

  it('joins a block to its source range', () => {
    const crash = items.findIndex((item) => item.label === 'Crash')
    const clip = autoEditConnectorClip(blocks[crash]!, items[crash]!, 10)
    expect(clip).toBe(
      `polygon(${blocks[crash]!.leftPercent.toFixed(3)}% 0, ${(blocks[crash]!.leftPercent + blocks[crash]!.widthPercent).toFixed(3)}% 0, 72.000% 100%, 65.000% 100%)`,
    )
  })

  it('links each marker to the segments it moves', () => {
    const labels = (key: Parameters<typeof autoEditItemsForAnchor>[1]) =>
      autoEditItemsForAnchor(items, key).map((item) => item.label)
    expect(labels('hook.start')).toEqual(['Cold open'])
    expect(labels('moment.start')).toEqual(['Replay ×2', 'Push-in'])
    expect(labels('moment.peak')).toEqual(['Crash'])
    expect(labels('moment.end')).toEqual(['Body', 'Replay ×2', 'Push-in', 'Crash'])
    expect(labels('resume')).toEqual(['Ending'])
    expect(labels('keep.start')).toEqual(['Body'])
    expect(labels('keep.end')).toEqual(['Ending'])
    expect(items.map((item) => item.trim)).toEqual([
      { start: 'hook.start', end: 'hook.end' },
      { start: 'keep.start', end: 'moment.end' },
      { start: 'moment.start', end: 'moment.end' },
      { start: 'moment.start', end: 'moment.end' },
      { start: 'moment.peak', end: 'moment.end' },
      { start: 'resume', end: 'keep.end' },
    ])
  })

  it('drags every section handle out to the clip instead of a fixed maximum length', () => {
    const edgesOf = (label: string) => {
      const item = items.find((entry) => entry.label === label)!
      return { item, edges: autoEditTrimEdges(item, items, built.anchors, SOURCE) }
    }
    const replay = edgesOf('Replay ×2')
    expect(replay.edges.map((edge) => [edge.key, edge.min, edge.max])).toEqual([
      ['moment.start', 0.5, 7.2 - 4 / 30],
      ['moment.end', 6 + 4 / 30, 10],
    ])
    const longReplay = buildAutoEditPlan(SOURCE, autoEditTrimClip(replay.item, replay.edges[0]!, 1, built.anchors, SOURCE))
    expect(longReplay.anchors.moment).toEqual({ start: 1, peak: 6.5, end: 7.2 })
    const replays = buildAutoEditSegmentRanges(longReplay.plan).filter((range) => range.segment.role === 'replay')
    for (const range of replays) expect(range.outputDurationSeconds).toBeCloseTo(6.2, 6)
    expect(replays).toHaveLength(2)
    expect(longReplay.plan.segments.filter((segment) => segment.role === 'body')).toHaveLength(1)

    const crash = edgesOf('Crash')
    expect(crash.edges[1]!.max).toBe(10)
    const longCrash = buildAutoEditPlan(SOURCE, autoEditTrimClip(crash.item, crash.edges[1]!, 8.9, built.anchors, SOURCE))
    expect(longCrash.anchors.moment.end).toBeCloseTo(8.9, 6)

    const hook = edgesOf('Cold open')
    expect([hook.edges[0]!.min, hook.edges[1]!.max]).toEqual([0.5, 10])
    const longHook = buildAutoEditPlan(SOURCE, autoEditTrimClip(hook.item, hook.edges[1]!, 8, built.anchors, SOURCE))
    expect(longHook.anchors.hook).toEqual({ start: 1.5, end: 8 })
    expect(longHook.changes).toEqual([])
  })

  it('fills the cut after the body with the replays, whichever edge moves', () => {
    const source: SegmentSource = { ...SOURCE, frames: 450 }
    const sections = withAutoEditBeat(DEFAULT_AUTO_EDIT_SECTIONS, CRASH_REPLAY, 'replay-2', false)
    const asked = buildAutoEditPlan(source, {
      ...ANCHORS,
      hook: null,
      moment: { start: 4.5, peak: 6, end: 7.5 },
      keep: { start: 0, end: 15 },
    }, { ...sections, pushIn: false, crash: false })
    expect(asked.plan.segments.map((segment) => [segment.role, segment.startFrame / 30, segment.endFrame / 30])).toEqual([
      ['body', 0, 7.5],
      ['replay', 4.5, 7.5],
      ['body', 10.5, 15],
    ])
    expect(asked.anchors.resume).toBe(10.5)
    expect(autoEditPlanDurationSeconds(asked.plan)).toBe(15)

    const laneOf = (plan: typeof built) => buildAutoEditLaneItems(buildAutoEditSegmentRanges(plan.plan), plan.anchors, CRASH_REPLAY)
    const edgeOf = (plan: typeof built, label: string, side: 'start' | 'end') => {
      const lane = laneOf(plan)
      const item = lane.find((entry) => entry.label === label)!
      return { item, edge: autoEditTrimEdges(item, lane, plan.anchors, source).find((entry) => entry.side === side)! }
    }
    const later = edgeOf(asked, 'Ending', 'start')
    expect(later.edge).toMatchObject({ key: 'resume', seconds: 10.5, fillRatio: 1 })
    const wider = buildAutoEditPlan(source, autoEditTrimClip(later.item, later.edge, 12, asked.anchors, source), { ...sections, pushIn: false, crash: false })
    expect([wider.anchors.moment.start, wider.anchors.moment.end, wider.anchors.resume]).toEqual([3, 7.5, 12])

    const bodyEnd = edgeOf(asked, 'Body', 'end')
    const shorter = buildAutoEditPlan(source, autoEditTrimClip(bodyEnd.item, bodyEnd.edge, 6.5, asked.anchors, source), { ...sections, pushIn: false, crash: false })
    expect([shorter.anchors.moment.start, shorter.anchors.moment.end, shorter.anchors.resume]).toEqual([2.5, 6.5, 10.5])

    const replayStart = edgeOf(asked, 'Replay', 'start')
    const longer = buildAutoEditPlan(source, autoEditTrimClip(replayStart.item, replayStart.edge, 3.5, asked.anchors, source), { ...sections, pushIn: false, crash: false })
    expect([longer.anchors.moment.start, longer.anchors.moment.end, longer.anchors.resume]).toEqual([3.5, 7.5, 11.5])

    const twice = buildAutoEditPlan(source, asked.anchors, { ...DEFAULT_AUTO_EDIT_SECTIONS, pushIn: false, crash: false })
    expect(twice.anchors.resume).toBe(13.5)
    const twiceEnding = edgeOf(twice, 'Ending', 'start')
    expect(twiceEnding.edge.fillRatio).toBe(2)
    const halved = buildAutoEditPlan(source, autoEditTrimClip(twiceEnding.item, twiceEnding.edge, 10.5, twice.anchors, source), { ...DEFAULT_AUTO_EDIT_SECTIONS, pushIn: false, crash: false })
    expect([halved.anchors.moment.start, halved.anchors.resume]).toEqual([6, 10.5])
  })

  it('takes the trims and beats from the chosen preset', () => {
    const preset: AutoEditStyle = {
      ...CRASH_REPLAY,
      id: 'learned-preset',
      name: 'Slow peak',
      coldOpen: false,
      bodyBreak: 'peak',
      bodyResume: 'peak',
      beats: [{ ...CRASH_REPLAY.beats[3]!, id: 'slow', role: 'crash', from: 'start', to: 'peak', speed: 0.25, look: 'none', audio: 'source' }],
      cues: [],
    }
    const learned = buildAutoEditPlan(SOURCE, ANCHORS, DEFAULT_AUTO_EDIT_SECTIONS, preset)
    const learnedItems = buildAutoEditLaneItems(buildAutoEditSegmentRanges(learned.plan), learned.anchors, preset)
    expect(learnedItems.map((item) => [item.label, item.trim])).toEqual([
      ['Body', { start: 'keep.start', end: 'moment.peak' }],
      ['Crash', { start: 'moment.start', end: 'moment.peak' }],
      ['Ending', { start: 'moment.peak', end: 'keep.end' }],
    ])
    expect(autoEditBeats(learned.anchors, DEFAULT_AUTO_EDIT_SECTIONS, learned.cues, preset)).toEqual([
      { id: 'slow', kind: 'beat', tone: 'crash', label: 'Crash', detail: '6.00–6.50 s at 0.25× speed', amount: '+2.00 s', on: true },
    ])
  })

  it('keeps body pieces that cuts separate as one block and lists its cuts', () => {
    const withCuts = buildAutoEditPlan(SOURCE, { ...ANCHORS, cuts: [{ start: 2, end: 2.5 }, { start: 3, end: 3.4 }] }, DEFAULT_AUTO_EDIT_SECTIONS)
    const cutItems = buildAutoEditLaneItems(buildAutoEditSegmentRanges(withCuts.plan), withCuts.anchors, CRASH_REPLAY)
    expect(cutItems.map((item) => item.label)).toEqual(['Cold open', 'Body', 'Replay ×2', 'Push-in', 'Crash', 'Ending'])
    const body = cutItems[1]!
    expect(body.ranges).toHaveLength(3)
    expect(body.lengthText).toBe(`${body.outputDurationSeconds.toFixed(2)}s · 2 cuts`)
    expect([body.sourceStartSeconds, body.sourceEndSeconds]).toEqual([0.5, 7.2])
    expect(autoEditCutsInItem(body, withCuts.anchors)).toEqual([0, 1])
    expect(autoEditCutsInItem(cutItems[0]!, withCuts.anchors)).toEqual([])
    expect(body.trim).toEqual({ start: 'keep.start', end: 'moment.end' })

    const plain = buildAutoEditPlan(SOURCE, withCuts.anchors, { ...DEFAULT_AUTO_EDIT_SECTIONS, replays: false, pushIn: false, crash: false })
    const plainItems = buildAutoEditLaneItems(buildAutoEditSegmentRanges(plain.plan), plain.anchors, CRASH_REPLAY)
    expect(plainItems.map((item) => [item.label, item.ranges.length])).toEqual([['Cold open', 1], ['Body', 3]])
  })

  it('uses the outer kept range when the moment effects are off, even when a cut consumes its first frames', () => {
    const plain = buildAutoEditPlan(SOURCE, { ...ANCHORS, cuts: [{ start: 0.5, end: 2 }] }, {
      ...DEFAULT_AUTO_EDIT_SECTIONS, replays: false, pushIn: false, crash: false,
    })
    const clips = buildAutoEditLaneItems(buildAutoEditSegmentRanges(plain.plan), plain.anchors, CRASH_REPLAY)
    const body = clips[1]!
    expect(body.ranges[0]!.sourceStartSeconds).toBe(2)
    expect(body.sourceStartSeconds).toBe(0.5)
    expect(autoEditCutsInItem(body, plain.anchors)).toEqual([0])
    const edges = autoEditTrimEdges(body, clips, plain.anchors, SOURCE)
    expect(edges.map((edge) => [edge.key, edge.seconds])).toEqual([['keep.start', 0.5], ['keep.end', 10]])
    const trimmed = autoEditTrimClip(body, edges[1]!, 2, plain.anchors, SOURCE)
    expect(buildAutoEditPlan(SOURCE, trimmed).anchors.keep).toEqual({ start: 0.5, end: 2 })
  })

  it('trims every edge to the requested frame within its limits and holds the opposite edge in place', () => {
    for (const fps of [24, 29.97, 60]) {
      const source = { ...SOURCE, fps, frames: Math.round(fps * 10) }
      const draft = buildAutoEditPlan(source, ANCHORS)
      const clips = buildAutoEditLaneItems(buildAutoEditSegmentRanges(draft.plan), draft.anchors, CRASH_REPLAY)
      for (const clip of clips) {
        const edges = autoEditTrimEdges(clip, clips, draft.anchors, source)
        for (const edge of edges) {
          const opposite = edges.find((other) => other.side !== edge.side)!
          for (const requested of [-1, (edge.min + edge.max) / 2, 20]) {
            const trimmed = autoEditTrimClip(clip, edge, requested, draft.anchors, source)
            const next = buildAutoEditPlan(source, trimmed)
            const expectedFrame = Math.round(Math.max(edge.min, Math.min(requested, edge.max)) * fps)
            const slack = edge.key === 'resume' ? Math.ceil((edge.fillRatio ?? 0) / 2) : 0
            expect(Math.abs(autoEditAnchorSeconds(next.anchors, edge.key) * fps - expectedFrame)).toBeLessThanOrEqual(slack + 1e-6)
            expect(autoEditAnchorSeconds(next.anchors, opposite.key)).toBe(opposite.seconds)
            expect(buildAutoEditLaneItems(buildAutoEditSegmentRanges(next.plan), next.anchors, CRASH_REPLAY).some((entry) => entry.key === clip.key)).toBe(true)
          }
        }
      }
    }
  })

  it('can shorten the body past the old peak and keeps distinct edges when the moment and ending coincide', () => {
    const body = items[1]!
    const end = autoEditTrimEdges(body, items, built.anchors, SOURCE)[1]!
    const trimmed = buildAutoEditPlan(SOURCE, autoEditTrimClip(body, end, 4, built.anchors, SOURCE))
    expect(trimmed.anchors.moment.end).toBe(4)
    expect(trimmed.anchors.moment.peak).toBeLessThan(4)
    expect(trimmed.anchors.keep).toEqual(ANCHORS.keep)
    const coincident = buildAutoEditPlan(SOURCE, { ...ANCHORS, keep: { start: 0.5, end: ANCHORS.moment.end } })
    const clips = buildAutoEditLaneItems(buildAutoEditSegmentRanges(coincident.plan), coincident.anchors, CRASH_REPLAY)
    expect(clips[1]!.trim?.end).toBe('moment.end')
    expect(autoEditItemsForAnchor(clips, 'keep.end')).toEqual([])
  })

  it('moves the body start and end but never across the moment', () => {
    expect(autoEditWithAnchor(ANCHORS, 'keep.start', 1.2, 10).keep).toEqual({ start: 1.2, end: 10 })
    expect(autoEditWithAnchor(ANCHORS, 'keep.start', 6.5, 10).keep.start).toBe(6)
    expect(autoEditWithAnchor(ANCHORS, 'keep.start', -1, 10).keep.start).toBe(0)
    expect(autoEditWithAnchor(ANCHORS, 'keep.end', 8, 10).keep).toEqual({ start: 0.5, end: 8 })
    expect(autoEditWithAnchor(ANCHORS, 'keep.end', 7, 10).keep.end).toBe(7.2)
    expect(autoEditWithAnchor(ANCHORS, 'keep.end', 12, 10).keep.end).toBe(10)
    const trimmed = buildAutoEditPlan(SOURCE, autoEditWithAnchor(ANCHORS, 'keep.start', 2, 10), DEFAULT_AUTO_EDIT_SECTIONS)
    expect(trimmed.anchors.keep.start).toBe(2)
    expect(trimmed.anchors.hook!.start).toBeGreaterThanOrEqual(2)
    expect(trimmed.changes).toContain('Moved the cold-open hook inside the kept range.')
  })

  it('creates a hook when a hook marker moves on a draft without one', () => {
    const noHook = { ...ANCHORS, hook: null }
    expect(autoEditWithAnchor(noHook, 'hook.end', 4, 10).hook).toEqual({ start: 1.5, end: 4 })
    expect(autoEditWithAnchor(noHook, 'hook.start', 9, 10).hook).toEqual({ start: 9, end: 10 })
  })

  it('states what each beat adds and lists the sound cues', () => {
    const beats = autoEditBeats(built.anchors, DEFAULT_AUTO_EDIT_SECTIONS, built.cues, CRASH_REPLAY)
    expect(beats.map((beat) => [beat.id, beat.label, beat.amount, beat.on])).toEqual([
      ['coldOpen', 'Cold open', '+2.00 s', true],
      ['replay-1', 'Replay', '1.20 s', true],
      ['replay-2', 'Zoom 2nd pass 1.9×', '1.20 s', true],
      ['push-in', 'Push-in', '+1.20 s', true],
      ['crash', 'Crash', '+1.40 s', true],
      ['sounds', 'Sounds', '5 cues', true],
    ])
    expect(beats.map((beat) => beat.detail).slice(1, 5)).toEqual([
      '6.00–7.20 s in place of the cut 7.20–9.60 s',
      'The replay again, punched in 1.9×',
      '6.00–7.20 s again, zooming to 2× on the subject',
      '6.50–7.20 s at half speed, crash look, pitch drop',
    ])
    expect(beats[5]!.detail).toBe('riser, impact ×2, glitch, shutdown')
    const quiet = autoEditBeats(built.anchors, { ...DEFAULT_AUTO_EDIT_SECTIONS, replays: false, pushIn: false, crash: false }, [], CRASH_REPLAY)
    expect(quiet.filter((beat) => beat.kind === 'beat').map((beat) => beat.on)).toEqual([false, false, false, false])
    expect(quiet[5]!.detail).toBe('Nothing to cue without a replay, push-in or crash')
  })

  it('removes the punch-in on its own and keeps the plain replay', () => {
    const noPunch = withAutoEditBeat(DEFAULT_AUTO_EDIT_SECTIONS, CRASH_REPLAY, 'replay-2', false)
    expect(noPunch).toEqual({ ...DEFAULT_AUTO_EDIT_SECTIONS, skip: ['replay-2'] })
    const plan = buildAutoEditPlan(SOURCE, ANCHORS, noPunch)
    const labels = buildAutoEditLaneItems(buildAutoEditSegmentRanges(plan.plan), plan.anchors, CRASH_REPLAY).map((item) => item.label)
    expect(labels).toEqual(['Cold open', 'Body', 'Replay', 'Push-in', 'Crash', 'Ending'])
    expect(autoEditBeats(plan.anchors, noPunch, plan.cues, CRASH_REPLAY).map((beat) => [beat.label, beat.on])).toEqual([
      ['Cold open', true], ['Replay', true], ['Zoom 2nd pass 1.9×', false], ['Push-in', true], ['Crash', true], ['Sounds', true],
    ])

    const noReplays = withAutoEditBeat(noPunch, CRASH_REPLAY, 'replay-1', false)
    expect(noReplays).toEqual({ ...DEFAULT_AUTO_EDIT_SECTIONS, replays: false, skip: [] })
    const punchOnly = withAutoEditBeat(noReplays, CRASH_REPLAY, 'replay-2', true)
    expect(punchOnly).toEqual({ ...DEFAULT_AUTO_EDIT_SECTIONS, skip: ['replay-1'] })
    const restored = withAutoEditBeat(punchOnly, CRASH_REPLAY, 'replay-1', true)
    expect(restored).toEqual(DEFAULT_AUTO_EDIT_SECTIONS)
    expect(withAutoEditBeat(restored, CRASH_REPLAY, 'not-a-beat', false)).toBe(restored)
  })

  it('describes a segment and the limits of a marker', () => {
    const crash = ranges.find((range) => range.label === 'Crash')!
    expect(autoEditSegmentFacts(crash.segment)).toBe('half speed, in-between frames · zoom 1× → 2.7× · crash look · sound pitched down')
    const punch = ranges.find((range) => range.label === 'Replay 1.9×')!
    expect(autoEditSegmentFacts(punch.segment)).toBe('normal speed · held at 1.9× · source sound')
    expect(autoEditAnchorRule('moment.peak')).toBe('Peak sits between the start and the end.')
    expect(autoEditAnchorRule('hook.end')).toBe('The hook can be any length inside the body.')
  })

  it('spaces ruler ticks by the clip length', () => {
    expect(autoEditTicks(10).map((tick) => tick.label)).toEqual(['0 s', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'])
    expect(autoEditTicks(45).map((tick) => tick.seconds)).toEqual([0, 10, 20, 30, 40])
    expect(autoEditTicks(0)).toEqual([])
  })
})
