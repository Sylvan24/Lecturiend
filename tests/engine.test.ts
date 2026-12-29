import { describe, expect, it, vi } from 'vitest'

vi.mock('transcribe-cpp', () => ({}))
const { Engine, interpolate } = await import('../src/engine/engine')
const { StreamRecognizer } = await import('../src/engine/recognizer')
const { BatchEngine } = await import('../src/engine/batch')

// Models are not loaded; the tests cover the loops that coordinate them.
function bare(): any {
  const e = new Engine(() => {}) as any
  e.cfg = { terms: [], liveTranslation: true, translateLater: false, eco: false, models: {}, startOffsetMs: 0 }
  e.vad = { silenceMs: 0 }
  e.asr = { decodedMs: 0 }
  e.translated = []
  e.mt = { translate: async (r: { text: string }) => (e.translated.push(r.text), 'x') }
  return e
}
const job = (id: number, src: string): unknown => ({ segment: { id, t0: 0, t1: 1, src, tgt: '', done: false }, refineFrom: null, refined: null, endedAt: 0 })

describe('translation loop', () => {
  it('creates fewer drafts on battery power', async () => {
    for (const [eco, drafts] of [[false, 1], [true, 0]] as const) {
      const e = bare()
      e.cfg.eco = eco
      e.segmenter = { text: 'so this is a long and', pending: [], quietMs: () => 0 }
      e.live = { id: 1, src: e.segmenter.text, translated: '', stable: '', hypothesis: '' }
      await e.translateLive()
      expect(e.translated.length).toBe(drafts)
    }
  })
  it('consults the third model only on disagreement and not on battery power', async () => {
    for (const [second, eco, asked, result] of [
      ['我们今天讲特征值', false, 0, '我们今天讲特征值'],
      ['我们明天将特征', false, 1, '我们今天讲特征值。'],
      ['我们明天将特征', true, 0, '我们明天将特征']
    ] as const) {
      const e = bare()
      let n = 0
      e.cfg.eco = eco
      e.reader = { slice: async () => new Float32Array(16000) }
      e.judge = { run: async () => (n++, '我们今天讲特征值。') }
      const j = { ...(job(1, '我们今天讲特征值') as { segment: { src: string } }), refined: second, from: 0, settled: false }
      e.toRefine.push(j)
      await e.refineLoop()
      expect(n).toBe(asked)
      expect(j.segment.src).toBe(result)
    }
  })
  it('reassigns captions to the matching speaker after the whole recording', async () => {
    const e = bare()
    e.cfg.models.diar = 'x'
    e.toRefine = { push: () => {} }
    e.refineLoop = async () => {}
    e.captions = [{ id: 1, t0: 0, t1: 5000, spk: 1 }, { id: 2, t0: 5000, t1: 10_000, spk: 2 }, { id: 3, t0: 10_000, t1: 15_000, spk: 1 }, { id: 4, t0: 15_000, t1: 20_000, spk: 2 }, { id: 5, t0: 20_000, t1: 28_000, spk: 1 }]
    const sent: unknown[] = []
    e.emit = (x: { type: string }) => x.type === 'segment' && sent.push(x)
    e.report = () => {}
    e.reader = { slice: async (a: number) => a }
    // The last caption is attributed to the first speaker but matches the voice of the second.
    e.voices = (at: number) => Float32Array.from(at < 5000 || (at >= 10_000 && at < 15_000) ? [1, 0] : [0, 1])
    await e.recheck({ current: (n: number) => n, voiceprint: e.voices })
    expect(e.captions.map((c: { spk: number }) => c.spk)).toEqual([1, 2, 1, 2, 2])
    expect(sent).toHaveLength(1)
  })
  it('reduces sentence end probing when the success rate is low', async () => {
    for (const [answer, least, most] of [['and so on without an end', 25, 45], ['One sentence. And the next', 100, 100]] as const) {
      const e = bare()
      let looks = 0
      e.refiner = { hear: async () => (looks++, { text: answer, complete: null }) }
      e.history = { slice: () => new Float32Array(1) }
      e.segmenter = { pending: [{ text: 'One', t0: 0, t1: 100 }], cutAfter: () => ({}) }
      e.finishSentence = e.showLive = () => {}
      for (let i = 0; i < 100; i++) await e.probe()
      expect(looks).toBeGreaterThanOrEqual(least)
      expect(looks).toBeLessThanOrEqual(most)
    }
  })
  it('processes a sentence that is queued while the loop is ending', async () => {
    const e = bare()
    void e.translateLoop() // finds no work and is about to return
    e.toTranslate.push(job(1, 'The last sentence of the lecture.'))
    void e.translateLoop()
    await new Promise((r) => setTimeout(r, 20))
    expect(e.translated).toEqual(['The last sentence of the lecture.'])
    expect(e.translating).toBe(false)
  })
  it('keeps the context prefix stable for cache reuse', () => {
    const e = bare()
    let reused = 0
    let before: { id: number }[] = []
    for (let id = 1; id <= 60; id++) {
      const now = [...e.context(id)]
      if (before.every((t, i) => now[i]?.id === t.id)) reused++
      expect(now.length).toBeLessThanOrEqual(16)
      if (id > 1) expect(now[now.length - 1].id).toBe(id - 1)
      before = now
      e.remember(id, `Sentence ${id}.`, `第${id}句。`)
    }
    expect(reused).toBeGreaterThanOrEqual(55)
    // A deferred caption only receives preceding captions as context.
    expect(e.context(58).map((t: { id: number }) => t.id).every((id: number) => id < 58)).toBe(true)
  })
  it('reuses a complete translation from the preceding pause', async () => {
    const e = bare()
    const word = (text: string, t0: number): unknown => ({ text, t0, t1: t0 + 200 })
    e.segmenter.push([word('This', 0), word(' is', 300), word(' the', 600), word(' end.', 900)])
    e.asr.decodedMs = 2000
    e.vad.silenceMs = 300
    e.showLive()
    await new Promise((r) => setTimeout(r, 10))
    expect(e.translated).toEqual(['This is the end.'])
    e.toTranslate.push(job(e.live.id, 'This is the end.'))
    await e.translateLoop()
    expect(e.translated).toHaveLength(1)
    // Any correction of the text requires a new translation.
    e.toTranslate.push(job(e.live.id, 'This is the end!'))
    await e.translateLoop()
    expect(e.translated).toHaveLength(2)
  })
  it('reuses a refinement from the preceding pause', async () => {
    const e = bare()
    const word = (text: string, t0: number): unknown => ({ text, t0, t1: t0 + 200 })
    let heard = 0
    e.refiner = { takesTerms: true, hear: async () => (heard++, { text: 'This is the end.', complete: 9 }) }
    e.refineLoad = 0.1
    e.segmenter.push([word('This', 0), word(' is', 300), word(' an', 600), word(' end.', 900)])
    e.asr.decodedMs = 2000
    e.vad.silenceMs = 100
    expect(e.earlyDue).toBe(false)
    e.vad.silenceMs = 300
    expect(e.earlyDue).toBe(true)
    await e.hearEarly()
    expect(e.earlyDue).toBe(false)
    e.toRefine.push({ ...(job(e.early.id, e.early.src) as object), refineFrom: 0, sure: 0 })
    await e.refineLoop()
    await new Promise((r) => setTimeout(r, 10))
    expect(heard).toBe(1)
    expect(e.translated).toContain('This is the end.')
  })
})

describe('end of a caption', () => {
  const word = (text: string, t0: number): unknown => ({ text, t0, t1: t0 + 200 })
  const open = (answer: { text: string; complete: number | null }): any => {
    const e = bare()
    e.cfg.srcLang = 'en'
    e.nextId = 1
    e.history = { slice: () => new Float32Array(1600), endMs: 2000, quietest: (_a: number, _b: number, near: number) => near }
    e.refineLoad = 0.05
    e.refiner = { hear: async () => answer }
    e.segmenter.push([word('This', 0), word(' is', 300), word(' all', 600), word(' we', 900), word(' know', 1200)])
    return e
  }
  it('waits longer if the second pass considers the sentence incomplete', async () => {
    const waits: number[] = []
    for (const complete of [-5, 2, 10]) {
      const e = open({ text: 'This is all we know.', complete })
      await e.hearEarly()
      waits.push(e.pauseMs)
      // The assessment no longer applies once further words arrive.
      e.segmenter.push([word(' about', 1500)])
      expect(e.pauseMs).toBeUndefined()
    }
    expect(waits).toEqual([1300, 900, 288])
    expect(interpolate([[0, 100], [10, 200]], 5)).toBe(150)
  })
  it('uses constant durations if the speech library does not assess sentences', async () => {
    const e = open({ text: 'This is all we know.', complete: null })
    await e.hearEarly()
    expect(e.pauseMs).toBeUndefined()
  })
  it('separates a sentence that ended before the pause', async () => {
    const e = open({ text: 'This is all. We know', complete: -1 })
    const cuts: string[] = []
    e.finishSentence = (c: { text: string }, refined: string) => (cuts.push(`${c.text}|${refined}`), e.nextId++)
    await e.hearEarly()
    expect(cuts).toEqual(['This is all|This is all.'])
    expect(e.segmenter.text).toBe('we know')
    // The remaining text has been recognized as well and is not processed again.
    expect(e.early).toMatchObject({ id: 2, src: 'we know', text: 'We know' })
  })
})

describe('silence in the stream', () => {
  const stream = (): any => {
    const fed: number[] = []
    const r = Object.create(StreamRecognizer.prototype)
    Object.defineProperty(r, 'stepMs', { value: 560 })
    Object.assign(r, { seen: 0, fedMs: 0, atMs: 5000, creditMs: 0, shifts: [{ from: 0, by: 5000 }], fed })
    r.stream = { feed: async (pcm: Float32Array) => (fed.push(pcm.length / 16), { resultChanged: false }) }
    return r
  }
  it('replaces the silence inserted at a pause by the silence that follows', async () => {
    const r = stream()
    await r.feed(new Float32Array(1000 * 16))
    await r.settle(new Float32Array(1600))
    const inserted = r.fed[1]
    // The recognizer processes complete steps only.
    expect((1000 + inserted) % 560).toBe(0)
    expect(r.sessionMs(900)).toBe(5900)
    expect(r.sessionMs(1000 + inserted - 1)).toBe(6000)
    let skipped = 0
    while (r.skip(80)) skipped += 80
    expect(inserted - skipped).toBeLessThan(80)
    await r.feed(new Float32Array(500 * 16))
    // Positions after the pause refer to the recording, no matter how much silence was omitted.
    expect(r.sessionMs(1000 + inserted + 200)).toBe(6000 + skipped + 200)
    expect(r.skip(80)).toBe(false)
  })
})

describe('file queue', () => {
  const model = (log: string[], name: string): object => ({ renew: () => log.push(`renew ${name}`), dispose: () => log.push(`dispose ${name}`), stop: () => log.push(`stop ${name}`) })
  const made = (log: string[]): any => {
    const e = new BatchEngine(() => {}) as any
    e.cfg = { terms: [], models: { mt: 'm' }, devices: {}, srcLang: 'en', tgtLang: 'zh', voices: [] }
    e.starting = e.following = Promise.resolve()
    e.refiner = model(log, 'refiner')
    e.mt = model(log, 'mt')
    return e
  }
  it('keeps models loaded after a finished file', async () => {
    const log: string[] = []
    const e = made(log)
    await e.finish()
    expect(e.kept.refiner).toBeTruthy()
    expect(log).toEqual([])
  })
  it('releases models after a failure or a memory shortage', async () => {
    const log: string[] = []
    const failed = made(log)
    failed.stopped = true
    await expect(failed.finish()).rejects.toThrow()
    expect(failed.kept).toBeNull()
    const small = made(log)
    small.refiner = null
    await small.finish()
    expect(small.kept).toBeNull()
    expect(log).toContain('stop mt')
  })
  it('accepts repeated finish requests', async () => {
    const e = made([])
    await expect(Promise.all([e.finish(), e.finish()])).resolves.toBeTruthy()
  })
  it('propagates errors so that the file is not marked as complete', async () => {
    const e = made([])
    e.following = Promise.reject(new Error('device lost'))
    await expect(e.finish()).rejects.toThrow('device lost')
  })
})

describe('segment of a file in which the model stops early', () => {
  const word = (text: string, t0Ms: number): object => ({ text, t0Ms, t1Ms: t0Ms + 500 })
  const run = async (first: object, answers: object[]): Promise<{ r: { text: string; words: { t0Ms: number }[] }; asked: number[] }> => {
    const e = new BatchEngine(() => {}) as any
    const asked: number[] = []
    e.refiner = { runTimed: async ([pcm]: Float32Array[]) => (asked.push(pcm.length / 16), [answers.shift()]) }
    // Progress has to be reported before every repetition, otherwise the watchdog replaces the engine. The real function
    // needs an open recording, but returns early in the first second of the process: this test once failed on slow starts.
    let reports = 0
    e.report = () => reports++
    const r = await e.hearRest(first, new Float32Array(20_000 * 16))
    expect(reports).toBeGreaterThanOrEqual(asked.length)
    return { r, asked }
  }
  it('continues after the last word', async () => {
    const { r, asked } = await run({ text: 'one two', words: [word('one', 0), word('two', 1000)], partial: true }, [{ text: 'three', words: [word('three', 200)] }])
    expect([r.text, r.words[2].t0Ms, asked]).toEqual(['one two three', 1700, [18_500]])
  })
  it('ends even if the model never finds a word', async () => {
    const nothing = { text: '', words: [], partial: true }
    const { r, asked } = await run(nothing, Array.from({ length: 9 }, () => nothing))
    expect([r.text, asked]).toEqual(['', [16_000, 12_000, 8000, 4000]])
  })
})

describe('two models for one file', () => {
  const heard = { text: '我门开始', words: ['我', '门', '开', '始'].map((text, i) => ({ text, t0Ms: i * 100, t1Ms: i * 100 + 100 })) }
  const reword = (second: string): { text: string; words: unknown[] } => {
    const e = new BatchEngine(() => {}) as any
    e.refiner = { takesTerms: false }
    return e.reword(heard, second)
  }
  it('combines the words of the second with the timestamps of the first', () => {
    const r = reword('我们开始。')
    expect(r.text).toBe('我们开始。')
    expect(r.words[3]).toEqual({ text: '始', t0Ms: 300, t1Ms: 400 })
  })
  it('keeps the first if the second is empty or repetitive', () => {
    expect(reword('')).toBe(heard)
    expect(reword('好'.repeat(200))).toBe(heard)
  })
})
