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
