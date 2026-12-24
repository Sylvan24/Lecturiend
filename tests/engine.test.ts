import { describe, expect, it, vi } from 'vitest'

vi.mock('transcribe-cpp', () => ({}))
const { Engine } = await import('../src/engine/engine')
const { BatchEngine } = await import('../src/engine/batch')

// The models are not loaded here; the loops between them are what is tested.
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
  it('makes fewer drafts on battery', async () => {
    for (const [eco, drafts] of [[false, 1], [true, 0]] as const) {
      const e = bare()
      e.cfg.eco = eco
      e.segmenter = { text: 'so this is a long and', pending: [], quietMs: () => 0 }
      e.live = { id: 1, src: e.segmenter.text, translated: '', stable: '', hypothesis: '' }
      await e.translateLive()
      expect(e.translated.length).toBe(drafts)
    }
  })
  it('asks the third model only where the other two disagree, and not on battery', async () => {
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
  it('gives a caption to the person it sounds like once everything has been heard', async () => {
    const e = bare()
    e.cfg.models.diar = 'x'
    e.toRefine = { push: () => {} }
    e.refineLoop = async () => {}
    e.captions = [{ id: 1, t0: 0, t1: 5000, spk: 1 }, { id: 2, t0: 5000, t1: 10_000, spk: 2 }, { id: 3, t0: 10_000, t1: 15_000, spk: 1 }, { id: 4, t0: 15_000, t1: 20_000, spk: 2 }, { id: 5, t0: 20_000, t1: 28_000, spk: 1 }]
    const sent: unknown[] = []
    e.emit = (x: { type: string }) => x.type === 'segment' && sent.push(x)
    e.report = () => {}
    e.reader = { slice: async (a: number) => a }
    // The last caption was given to the first speaker but sounds like the second.
    e.voices = (at: number) => Float32Array.from(at < 5000 || (at >= 10_000 && at < 15_000) ? [1, 0] : [0, 1])
    await e.recheck({ current: (n: number) => n, voiceprint: e.voices })
    expect(e.captions.map((c: { spk: number }) => c.spk)).toEqual([1, 2, 1, 2, 2])
    expect(sent).toHaveLength(1)
  })
  it('looks for sentence ends less often where there are hardly any', async () => {
    for (const [answer, least, most] of [['and so on without an end', 25, 45], ['One sentence. And the next', 100, 100]] as const) {
      const e = bare()
      let looks = 0
      e.refiner = { run: async () => (looks++, answer) }
      e.history = { slice: () => new Float32Array(1) }
      e.segmenter = { pending: [{ text: 'One', t0: 0, t1: 100 }], cutAfter: () => ({}) }
      e.finishSentence = e.showLive = () => {}
      for (let i = 0; i < 100; i++) await e.probe()
      expect(looks).toBeGreaterThanOrEqual(least)
      expect(looks).toBeLessThanOrEqual(most)
    }
  })
  it('does not overlook a sentence that arrives while it is about to stop', async () => {
    const e = bare()
    void e.translateLoop() // finds nothing to do and is on its way out
    e.toTranslate.push(job(1, 'The last sentence of the lecture.'))
    void e.translateLoop()
    await new Promise((r) => setTimeout(r, 20))
    expect(e.translated).toEqual(['The last sentence of the lecture.'])
    expect(e.translating).toBe(false)
  })
  it('keeps the start of the context until it is long, so the translator can reuse it', () => {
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
    // A caption that was put off only sees what came before it.
    expect(e.context(58).map((t: { id: number }) => t.id).every((id: number) => id < 58)).toBe(true)
  })
  it('translates a sentence once when it was already complete during the pause', async () => {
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
    // Any correction of the words needs a new translation.
    e.toTranslate.push(job(e.live.id, 'This is the end!'))
    await e.translateLoop()
    expect(e.translated).toHaveLength(2)
  })
  it('hears a sentence again during the pause and does not repeat that work afterwards', async () => {
    const e = bare()
    const word = (text: string, t0: number): unknown => ({ text, t0, t1: t0 + 200 })
    let heard = 0
    e.refiner = { takesTerms: true, run: async () => (heard++, 'This is the end.') }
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

describe('several files', () => {
  const model = (log: string[], name: string): object => ({ renew: () => log.push(`renew ${name}`), dispose: () => log.push(`dispose ${name}`), stop: () => log.push(`stop ${name}`) })
  const made = (log: string[]): any => {
    const e = new BatchEngine(() => {}) as any
    e.cfg = { terms: [], models: { mt: 'm' }, devices: {}, srcLang: 'en', tgtLang: 'zh', voices: [] }
    e.starting = e.following = Promise.resolve()
    e.refiner = model(log, 'refiner')
    e.mt = model(log, 'mt')
    return e
  }
  it('keeps the models of a finished file', async () => {
    const log: string[] = []
    const e = made(log)
    await e.finish()
    expect(e.kept.refiner).toBeTruthy()
    expect(log).toEqual([])
  })
  it('keeps nothing after a failure or when models were unloaded for lack of memory', async () => {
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
  it('may be told twice that the recording is over', async () => {
    const e = made([])
    await expect(Promise.all([e.finish(), e.finish()])).resolves.toBeTruthy()
  })
  it('passes an error on, so that the file does not count as complete', async () => {
    const e = made([])
    e.following = Promise.reject(new Error('device lost'))
    await expect(e.finish()).rejects.toThrow('device lost')
  })
})

describe('two models for one file', () => {
  const heard = { text: '我门开始', words: ['我', '门', '开', '始'].map((text, i) => ({ text, t0Ms: i * 100, t1Ms: i * 100 + 100 })) }
  const reword = (second: string): { text: string; words: unknown[] } => {
    const e = new BatchEngine(() => {}) as any
    e.refiner = { takesTerms: false }
    return e.reword(heard, second)
  }
  it('takes the words of the second and the times of the first', () => {
    const r = reword('我们开始。')
    expect(r.text).toBe('我们开始。')
    expect(r.words[3]).toEqual({ text: '始', t0Ms: 300, t1Ms: 400 })
  })
  it('keeps the first when the second is empty or repeats itself', () => {
    expect(reword('')).toBe(heard)
    expect(reword('好'.repeat(200))).toBe(heard)
  })
})
