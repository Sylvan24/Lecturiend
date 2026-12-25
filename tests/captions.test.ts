import { describe, expect, it } from 'vitest'
import { alignWords, joinWords, toSentences, type TimedWord, retime } from '../src/engine/captions'
import { widePunctuation } from '../src/engine/text'

/** One word every 400 ms with a duration of 300 ms. */
const timed = (text: string, split: RegExp = /\S+/g): { text: string; t0Ms: number; t1Ms: number }[] =>
  [...text.matchAll(split)].map((m, i) => ({ text: m[0], t0Ms: i * 400, t1Ms: i * 400 + 300 }))
const bare = (s: string): string => s.replace(/\s+/g, ' ').trim()

describe('captions from a recording', () => {
  it('cuts at sentence ends and preserves word timestamps', () => {
    const text = 'We measured the first result here. Then Dr. Smith repeated it 3.5 times, and it held.'
    const s = toSentences(alignWords(text, timed(text), 10_000))
    expect(s.map((x) => x.text)).toEqual(['We measured the first result here.', 'Then Dr. Smith repeated it 3.5 times, and it held.'])
    expect([s[0].t0, s[0].t1, s[1].t0]).toEqual([10_000, 12_300, 12_400])
    expect(s.every((x) => x.closed)).toBe(true)
  })
  it('restores punctuation missing from word timestamps', () => {
    const text = 'So, "this works" (mostly), right?'
    const words = timed('So this works mostly right')
    expect(toSentences(alignWords(text, words, 0))[0].text).toBe(text)
  })
  it('supports text without spaces', () => {
    const text = '今天讨论矩阵的特征值。接下来看一个例子，它很简单。'
    const s = toSentences(alignWords(text, timed(text, /[\u3400-\u9fff]/g), 0))
    expect(s.map((x) => x.text)).toEqual(['今天讨论矩阵的特征值。', '接下来看一个例子，它很简单。'])
  })
  it('divides long sentences without losing words', () => {
    const text = Array.from({ length: 200 }, (_, i) => `word${i}${i % 17 === 9 ? ',' : ''}`).join(' ')
    const s = toSentences(alignWords(text, timed(text), 0))
    expect(bare(s.map((x) => x.text).join(' '))).toBe(text)
    expect(Math.max(...s.map((x) => x.t1 - x.t0))).toBeLessThanOrEqual(12_000)
    expect(s[s.length - 1].closed).toBe(false)
  })
  it('merges a very short sentence with an immediately following one', () => {
    const w = (text: string, t0: number): TimedWord => ({ text, t0, t1: t0 + 300 })
    const near = [w('Okay.', 0), w(' Let', 400), w(' us', 700), w(' start.', 1000)]
    expect(toSentences(near)).toHaveLength(1)
    expect(toSentences([near[0], ...near.slice(1).map((x) => ({ ...x, t0: x.t0 + 3000, t1: x.t1 + 3000 }))])).toHaveLength(2)
  })
})

describe('joining overlapping segments', () => {
  const at = (text: string, t0: number): TimedWord[] => text.split(/(?= )/).map((t, i) => ({ text: t, t0: t0 + i * 400, t1: t0 + i * 400 + 300 }))
  const text = (w: TimedWord[]): string => w.map((x) => x.text).join('')
  it('switches at a common word away from the segment edges', () => {
    // The first segment ends inside "hypothesis", the second starts inside "measured".
    const a = at('We measured the first result and then the hypo.', 0)
    const b = at('sure the first result and then the hypothesis was wrong.', 450)
    b[0].t0 = 420
    expect(text(joinWords(a, b))).toBe('We measured the first result and then the hypothesis was wrong.')
  })
  it('switches by time if the segments have no common word', () => {
    const j = text(joinWords(at('one two three four', 0), at('uno due tre quattro cinque', 0)))
    expect(j).toBe('one two tre quattro cinque')
  })
  it('keeps all words without an overlap', () => {
    expect(text(joinWords(at('Yes.', 0), at('And now', 5000)))).toBe('Yes. And now')
    expect(joinWords([], at('And', 0))).toHaveLength(1)
    expect(joinWords(at('And', 0), [])).toHaveLength(1)
  })
  it('joins Chinese without spaces', () => {
    const zh = (s: string, t0: number): TimedWord[] => [...s].map((t, i) => ({ text: t, t0: t0 + i * 200, t1: t0 + i * 200 + 180 }))
    expect(text(joinWords(zh('今天讨论矩阵的特', 0), zh('论矩阵的特征值。', 600)))).toBe('今天讨论矩阵的特征值。')
  })
})

describe('widePunctuation', () => {
  it('converts punctuation in Chinese text and preserves numbers', () => {
    expect(widePunctuation('结果是3.5,不是4,对吗?好的.')).toBe('结果是3.5,不是4,对吗？好的。')
    expect(widePunctuation('如果一个矩阵, 乘以向量.')).toBe('如果一个矩阵，乘以向量。')
    expect(widePunctuation('Hello, world.')).toBe('Hello, world.')
  })
})

describe('timestamps from another model', () => {
  const w = (text: string, i: number): { text: string; t0Ms: number; t1Ms: number } => ({ text, t0Ms: i * 200, t1Ms: i * 200 + 200 })
  it('preserves all characters and punctuation in order', () => {
    const heard = ['我', '门', '今', '天', '学', '习', '网', '络'].map(w)
    const text = '我们今天来学习 BERT 网络。'
    const timed = retime(text, heard)
    expect(alignWords(text, timed, 1000).map((x) => x.text).join('')).toBe(text)
    expect(timed.find((x) => x.text === '学')!.t0Ms).toBe(800)
    expect(timed.find((x) => x.text === '络')!.t0Ms).toBe(1400)
    for (let i = 1; i < timed.length; i++) expect(timed[i].t0Ms).toBeGreaterThanOrEqual(timed[i - 1].t0Ms)
  })
  it('handles text without timestamps', () => {
    expect(retime('你好', [])).toEqual([])
    expect(retime('', [w('你', 0)])).toEqual([])
    expect(retime('甲乙', [w('丙', 0)]).every((x) => Number.isFinite(x.t0Ms))).toBe(true)
  })
})
