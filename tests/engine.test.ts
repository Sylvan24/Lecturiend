import { describe, expect, it, vi } from 'vitest'

vi.mock('transcribe-cpp', () => ({}))
const { Engine } = await import('../src/engine/engine')

// The models are not loaded here; the loops between them are what is tested.
function bare(): any {
  const e = new Engine(() => {}) as any
  e.cfg = { terms: [], liveTranslation: true, translateLater: false, eco: false, models: {}, startOffsetMs: 0 }
  e.translated = []
  e.mt = { translate: async (r: { text: string }) => (e.translated.push(r.text), 'x') }
  return e
}
const job = (id: number, src: string): unknown => ({ segment: { id, t0: 0, t1: 1, src, tgt: '', done: false }, refineFrom: null, refined: null, endedAt: 0 })

describe('translation loop', () => {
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
    for (let i = 1; i <= 40; i++) e.sources.set(i, `Sentence number ${i} about something of ordinary length.`)
    const seen = Array.from({ length: 40 }, (_, i) => e.background(i + 1) as string)
    const reused = seen.filter((s, i) => i > 0 && s.startsWith(seen[i - 1])).length
    expect(reused).toBeGreaterThanOrEqual(34)
    expect(Math.max(...seen.map((s) => s.length))).toBeLessThanOrEqual(700)
    expect(seen[39]).toContain('Sentence number 39 ')
  })
})
