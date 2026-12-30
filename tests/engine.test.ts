import { describe, expect, it, vi } from 'vitest'

vi.mock('transcribe-cpp', () => ({}))
const { Engine, interpolate } = await import('../src/engine/engine')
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
const job = (id: number, src: string): unknown => ({ stream: src, segment: { id, t0: 0, t1: 1, src, tgt: '', done: false }, refineFrom: null, refined: null, endedAt: 0 })

describe('consistency of source and translation', () => {
  /** Engine whose translator records its requests and answers with `reply`. */
  const talking = (reply: (r: any) => string = (r) => `<${r.text}>`): any => {
    const e = bare()
    e.requests = []
    e.cfg.srcLang = 'zh'
    e.cfg.tgtLang = 'en'
    e.mt = { translate: async (r: any) => (e.requests.push(r), reply(r)) }
    return e
  }
  const show = (e: any, src: string, more: object = {}): void => {
    e.live = { id: 1, src, translated: '', stable: '', hypothesis: '', shown: '', cut: null, ...more }
    e.liveAgain = 0
    e.segmenter = { text: src, pending: [], quietMs: () => 0 }
  }
  it('forces the displayed beginning only while the text grows', async () => {
    const e = talking()
    const shown = { translated: '主要栖息地是咸水鳄', stable: 'The main habitat', hypothesis: 'The main habitat of the' }
    show(e, '主要栖息地是咸水鳄并不是海洋而是河口', shown)
    await e.translateLive()
    show(e, '主要栖息的是咸水鳄并不是海洋而是河口', shown)
    await e.translateLive()
    expect(e.requests.map((r: any) => r.prefix)).toEqual(['The main habitat', ''])
    // The earlier attempt remains a draft, which the translator verifies.
    expect(e.requests[1].draft).toBe(shown.hypothesis)
  })
  it('never forces earlier text on a translation that may become final', async () => {
    const e = talking()
    show(e, '主要栖息地是河口。', { translated: '主要栖息地', stable: 'The main 7', hypothesis: 'The main 7 of the', shown: 'The main 7' })
    await e.translateLive()
    expect(e.requests[0].prefix ?? '').toBe('')
    // The displayed part is only preferred.
    expect(e.requests[0]).toMatchObject({ draft: 'The main 7 of the', firm: 10 })
  })
  /** Engine whose open caption consists of two sentences, of which the first one ends now. */
  const dividing = (hypothesis: string, shown: string): any => {
    const e = talking()
    const sent: any[] = []
    Object.assign(e, { emit: (x: any) => x.type === 'segment' && sent.push(x.segment), reader: { posMs: 9000 }, history: { quietest: (a: number) => a }, refineLoop: async () => {}, nextId: 1, sent })
    show(e, '我们先看定义。然后看例子', { translated: '我们先看定义。然后看例子', stable: '', hypothesis, shown })
    e.segmenter = { text: '然后看例子', pending: [{ t0: 4000 }], quietMs: () => 0 }
    e.finishSentence({ text: '我们先看定义。', t0: 1000, t1: 3000, lastT0: 2900, nextT0: 4000, reason: 'sentence', sure: 1 })
    return e
  }
  it('moves the translation of the second sentence to the next caption', () => {
    const e = dividing('We look at the definition first. Then we see an example', 'We look at the definition first. Then we see')
    expect(e.sent[0].tgt).toBe('We look at the definition first.')
    expect(e.live).toMatchObject({ id: 2, translated: '', stable: 'Then we see', hypothesis: 'Then we see an example' })
    expect(e.toRefine[0].draft).toBe('We look at the definition first.')
  })
  it('keeps the translation together if it has no sentence end at this position', () => {
    const e = dividing('We look at the definition first and then we see an example', 'We look at the definition first and')
    expect(e.sent[0].tgt).toBe('We look at the definition first and')
    expect(e.live).toMatchObject({ id: 2, hypothesis: '', stable: '' })
  })
  it('never asks for less text than is displayed', async () => {
    const e = talking()
    const shown = '请注意，在和巴拉克·奥巴马一起参加派对的位置，我们得到了一个图'
    show(e, 'Notice that at the pool party we got a graph with the right nodes', { translated: 'Notice that at the pool party we get a graph', stable: '请注意', hypothesis: shown + '，其中', shown })
    e.cfg.srcLang = 'en'
    e.cfg.tgtLang = 'zh'
    e.growth = 0.42
    await e.translateLive()
    expect(e.requests[0].prefix).toBe('')
    expect(e.requests[0].chars).toBeGreaterThanOrEqual(shown.length)
  })
  it('does not force moved text before it has been translated here', async () => {
    const e = talking()
    show(e, '然后看例子和习题的答案', { stable: 'Then we see', hypothesis: 'Then we see an example' })
    await e.translateLive()
    expect(e.requests[0].prefix).toBe('')
    expect(e.requests[0].draft).toBe('Then we see an example')
  })
  it('uses the translation of a pause only for the same text, context and terms', async () => {
    const text = '主要栖息地是河口。'
    for (const [change, used] of [
      [() => {}, true],
      [(e: any) => e.conversation.push({ id: 0, src: '前一句。', tgt: 'Before.' }), false],
      [(e: any) => (e.cfg.terms = [{ src: '河口', tgt: 'estuary' }]), false]
    ] as const) {
      const e = talking()
      show(e, text)
      await e.translateLive()
      change(e)
      await e.translateFinal(job(1, text))
      expect(e.requests.length > 1).toBe(!used)
    }
    const e = talking()
    show(e, text)
    await e.translateLive()
    await e.translateFinal(job(1, '主要栖息地不是河口。'))
    expect(e.requests.at(-1).text).toBe('主要栖息地不是河口。')
  })
  it('translates a contradictory sentence once more without context and does not remember an error', async () => {
    const before = { id: 0, src: '前一句。', tgt: 'It has 77 machines.' }
    const good = talking((r) => (r.history.length ? 'It has 77 of these.' : 'It has these.'))
    good.conversation.push({ ...before })
    const a = job(1, '它有这些东西。') as any
    await good.translateFinal(a)
    expect(a.segment.tgt).toBe('It has these.')
    expect(good.conversation.length).toBe(2)
    const bad = talking(() => 'It has 77 of these.')
    bad.conversation.push({ ...before })
    await bad.translateFinal(job(1, '它有这些东西。'))
    expect(bad.requests.length).toBe(2)
    expect(bad.conversation.length).toBe(1)
  })
  it('shows the corrected text together with newer words of the stream', () => {
    const e = talking()
    e.nextId = 1
    e.heard = { id: 1, text: '咸水鳄的主要栖息地。' }
    e.segmenter = { text: '咸水饿的主要栖息地并不是', pending: [], quietMs: () => 0 }
    expect(e.openText).toBe('咸水鳄的主要栖息地并不是')
  })
})

describe('translation loop', () => {
  it('creates fewer drafts on battery power', async () => {
    for (const [eco, drafts] of [[false, 1], [true, 0]] as const) {
      const e = bare()
      e.cfg.eco = eco
      e.segmenter = { text: 'so this is a long and', pending: [], quietMs: () => 0 }
      e.live = { id: 1, src: e.segmenter.text, translated: '', stable: '', hypothesis: '', shown: '' }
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
      e.segmenter = { text: '', pending: [{ text: 'One', t0: 0, t1: 100 }], cutAfter: () => ({}) }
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
})

describe('end of a caption', () => {
  const word = (text: string, t0: number): any => ({ text, t0, t1: t0 + 200 })
  /** An open sentence of which the recognizer has emitted five words, and a pause that began after 2.1 s. */
  const open = (answer: { text: string; complete: number | null }): any => {
    const e = bare()
    Object.assign(e.cfg, { srcLang: 'en', liveTranslation: false })
    e.nextId = 1
    e.passes = 0
    e.sent = []
    e.emit = (x: any) => x.type === 'segment' && e.sent.push(x.segment.src)
    e.history = { slice: () => new Float32Array(1600), endMs: 2400, quietest: (_a: number, _b: number, near: number) => near }
    e.refineLoad = 0.05
    e.refiner = { takesTerms: true, hear: async () => (e.passes++, answer) }
    e.segmenter.push([word(' This', 0), word(' is', 300), word(' all', 600), word(' we', 900), word(' know', 1200)])
    e.pauseAt = 2100
    e.vad.silenceMs = 300
    return e
  }
  const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 10))
  it('waits longer if the second pass considers the sentence incomplete', async () => {
    const waits: number[] = []
    for (const complete of [-5, 7, 14]) {
      const e = open({ text: 'This is all we know.', complete })
      await e.hearEarly()
      waits.push(e.pauseMs)
      e.pauseAt = null // the speaker continues
      expect(e.pauseMs).toBeNull()
    }
    expect(waits[0]).toBeGreaterThanOrEqual(2000)
    expect(waits[1]).toBeGreaterThan(600)
    expect(waits[1]).toBeLessThan(waits[0])
    expect(waits[2]).toBeLessThan(320)
    expect(interpolate([[0, 100], [10, 200]], 5)).toBe(150)
  })
  it('recognizes speech that the stream has omitted', async () => {
    for (const [confidence, ms, heard] of [[0.9, 2000, true], [0.2, 2000, false], [0.9, 800, false]] as const) {
      const e = open({ text: 'The function returns nothing.', complete: 14, confidence } as never)
      e.segmenter.flush()
      e.asr.decodedMs = 2200
      e.unheard = { from: 0, ms }
      expect(e.unheardDue).toBe(ms === 2000)
      e.advance()
      await settled()
      e.advance()
      await settled()
      expect(e.sent.at(-1)).toBe(heard ? 'The function returns nothing.' : undefined)
      // The same audio is not processed twice.
      expect(e.passes).toBe(ms === 2000 ? 1 : 0)
    }
  })
  it('hears a caption from the start of the speech that the stream has omitted', () => {
    const e = open({ text: '', complete: null })
    e.segmenter.flush()
    e.unheard = { from: 1000, ms: 4000 }
    e.accept([word('一个', 6000)])
    expect(e.heardFrom({ t0: 6000 })).toBe(1000)
    // The usual delay of the first word is not such speech.
    const usual = open({ text: '', complete: null })
    usual.segmenter.flush()
    usual.unheard = { from: 4600, ms: 1400 }
    usual.accept([word('一个', 6000)])
    expect(usual.heardFrom({ t0: 6000 })).toBe(5150)
  })
  it('uses constant durations if the speech library does not assess sentences', async () => {
    const e = open({ text: 'This is all we know.', complete: null })
    await e.hearEarly()
    expect(e.pauseMs).toBeNull()
    e.asr.decodedMs = 2100
    e.vad.silenceMs = 900
    e.advance()
    await settled()
    // The text of the second pass is used nevertheless.
    expect(e.sent.at(-1)).toBe('This is all we know.')
    expect(e.passes).toBe(1)
  })
  it('keeps an uncertain sentence open while the speaker writes on the board', async () => {
    const e = open({ text: 'And it says that the key', complete: 3 })
    e.cfg.liveTranslation = true
    await e.hearEarly()
    await settled()
    Object.assign(e.vad, { silenceMs: 1600 })
    e.asr.decodedMs = 3600
    e.advance()
    await settled()
    expect(e.sent).toEqual([])
    // Nothing of the translation is withheld in the meantime.
    expect(e.live.whole).toBe(true)
    expect(e.live.shown).toBe(e.live.hypothesis)
  })
  it('ends a caption before the recognizer has emitted its last words', async () => {
    const e = open({ text: 'This is all we know about it.', complete: 14 })
    e.advance()
    await settled()
    e.advance()
    expect(e.sent[0]).toBe('This is all we know about it.')
    expect(e.segmenter.pending).toHaveLength(0)
    expect(e.passes).toBe(1)
    // The missing words arrive late, partly after the speaker has continued.
    e.accept([word(' ab', 1700), word('out', 1750)])
    e.pauseAt = null
    e.resumedAt = 2600
    e.accept([word(' it', 2700), word('.', 2720), word(' But', 3000), word(' it', 3200)])
    expect(e.segmenter.text).toBe('But it')
    // The recording is heard again from the end of the pause, so that no word can be lost.
    expect(e.heardFrom(e.segmenter.pending[0])).toBeLessThanOrEqual(2600)
  })
  it('keeps a first word that is followed by another pause', async () => {
    const e = open({ text: 'This is all we know about it.', complete: 14 })
    await e.hearEarly()
    e.advance()
    const at = (now: number, near: boolean, silenceMs: number): void => {
      e.reader = { posMs: now }
      e.history.endMs = now
      Object.assign(e.vad, { near, silenceMs })
      e.trackPause()
    }
    // "So" is spoken from 2.6 to 2.9 s. The recognizer emits it during the pause that follows, after the late words.
    at(2700, true, 0)
    at(3300, false, 400)
    e.accept([word(' about', 1700), word(' it', 2000), word('.', 2020), word(' So', 3000)])
    expect(e.segmenter.text).toBe('So')
    at(3700, true, 0)
    e.accept([word(' the', 4000), word(' next', 4200)])
    expect(e.segmenter.text).toBe('So the next')
    expect(e.heardFrom(e.segmenter.pending[0])).toBeLessThanOrEqual(2600)
  })
  it('removes late words only, also in text without spaces', async () => {
    const after = (late: string[], tokens: any[]): string => {
      const e = open({ text: '', complete: null })
      Object.assign(e, { segmenter: new (e.segmenter.constructor)(), late, lastCutEnd: 2300, resumedAt: 3000 })
      e.accept(tokens)
      return e.segmenter.text
    }
    expect(after(['的'], [word('的', 2400), word('。', 2420), word('我', 3100), word('姐姐', 3300), word('说', 3500)])).toBe('我姐姐说')
    expect(after([], [word('。', 2400), word('我姐', 3100), word('姐', 3300)])).toBe('我姐姐')
    // The recognizer hears the first word slightly before the detector reports speech.
    expect(after([], [word(' and', 2960), word(' so', 3200)])).toBe('and so')
    // A late word that both models heard differently, in two parts.
    expect(after(['about'], [word(' a', 2400), word('board', 2450), word(' But', 3100)])).toBe('But')
  })
  it('separates a sentence that ended before the pause', async () => {
    const e = open({ text: 'This is all. We know', complete: -1 })
    await e.hearEarly()
    e.advance()
    expect(e.sent[0]).toBe('This is all.')
    expect(e.segmenter.text).toBe('we know')
    // The remaining text has been recognized as well and is not processed again.
    expect(e.assessed).toMatchObject({ id: 2, text: 'We know' })
    await settled()
    expect(e.passes).toBe(1)
  })
  it('retains the first words of a divided caption if they are heard incompletely afterwards', async () => {
    const answer = { text: 'This is all. We know about the old', complete: -1 }
    const e = open(answer)
    e.segmenter.push([word(' about', 1500), word(' the', 1700), word(' old', 1900)])
    await e.hearEarly()
    e.advance()
    expect(e.sent[0]).toBe('This is all.')
    // The border was within the first word, and the speaker has continued.
    answer.text = 'No about the old library.'
    e.pauseAt = null
    e.segmenter.push([word(' library', 2700)])
    await e.probe()
    expect(e.heard.text).toBe('We know about the old library.')
  })
  it('remembers a boundary until the stream has reached it', async () => {
    const e = open({ text: 'This is all we know. But', complete: -1 })
    await e.hearEarly()
    e.advance()
    e.pauseAt = null
    expect(e.sent).toEqual([])
    e.accept([word(' but', 2700), word(' there', 3000)])
    e.advance()
    expect(e.sent[0]).toBe('This is all we know.')
    expect(e.segmenter.text).toBe('but there')
    await settled()
    expect(e.sent.at(-1)).toBe('This is all we know.')
    expect(e.passes).toBe(1)
  })
  it('ends only long captions at a comma', () => {
    const text = 'We went to the old library, and there we met the others who'
    for (const [step, sent] of [[500, []], [1000, ['We went to the old library,']]] as const) {
      const e = open({ text: '', complete: null })
      e.segmenter.flush()
      e.segmenter.push(text.toLowerCase().replace(',', '').split(' ').map((w, i) => ({ text: ` ${w}`, t0: i * step, t1: i * step + step / 2 })))
      e.keep({ id: 1, to: 14_000, text, complete: null, compared: 0, audioMs: 14_000 })
      e.advance()
      expect(e.sent.slice(0, 1)).toEqual(sent)
    }
  })
  it('hears the same speech only once', async () => {
    const e = open({ text: 'This is all we know.', complete: 10 })
    e.pauseAt = null
    await e.probe()
    // The pause began before the end of the audio that the probe has heard.
    e.pauseAt = 2200
    await e.hearEarly()
    expect(e.assessed).toMatchObject({ text: 'This is all we know.', complete: 10 })
    expect(e.passes).toBe(1)
  })
  it('does not hear a caption again for a few new words unless the pause lasts', async () => {
    const e = open({ text: 'This is all we know.', complete: 3 })
    e.keep({ id: 1, to: 1500, text: 'This is all', complete: 1, compared: 0, audioMs: 1500 })
    expect(e.earlyDue).toBe(false)
    e.vad.silenceMs = 700
    expect(e.earlyDue).toBe(true)
    Object.assign(e.vad, { silenceMs: 300 })
    e.heard.to = 500
    expect(e.earlyDue).toBe(true)
  })
  it('waits for the assessment of the second pass before the constant pause applies', async () => {
    const e = open({ text: 'And it says that the key', complete: 3 })
    e.keep({ id: 1, to: 1500, text: 'This is all', complete: 1, compared: 0, audioMs: 1500 })
    e.asr.decodedMs = 3000
    e.vad.silenceMs = 620
    e.advance()
    expect(e.sent).toEqual([])
    e.vad.silenceMs = 660
    e.advance() // starts the second pass
    await settled()
    e.advance()
    expect(e.passes).toBe(1)
    expect(e.sent).toEqual([])
    // Without an assessment, for example on battery power, the caption ends after the constant pause.
    const plain = open({ text: '', complete: null })
    Object.assign(plain.cfg, { eco: true })
    Object.assign(plain, { refineOnGpu: false })
    plain.asr.decodedMs = 3000
    plain.vad.silenceMs = 900
    plain.advance()
    expect(plain.sent).toHaveLength(1)
  })
  it('confirms a probable sentence end as soon as the speaker has continued', async () => {
    for (const [complete, due] of [[6, true], [1, false]] as const) {
      const e = open({ text: 'This is all we know.', complete })
      await e.hearEarly()
      e.pauseAt = null
      e.segmenter.push([word(' but', 2700), word(' there', 3000)])
      expect(e.probeDue).toBe(false)
      e.segmenter.push([word(' is', 3300)])
      expect(e.probeDue).toBe(due)
    }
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
