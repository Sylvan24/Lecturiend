import { describe, expect, it } from 'vitest'
import { alignWords, toSentences, type TimedWord } from '../src/engine/captions'
import { widePunctuation } from '../src/engine/text'

/** One word every 400 ms, 300 ms long. */
const timed = (text: string, split: RegExp = /\S+/g): { text: string; t0Ms: number; t1Ms: number }[] =>
  [...text.matchAll(split)].map((m, i) => ({ text: m[0], t0Ms: i * 400, t1Ms: i * 400 + 300 }))
const bare = (s: string): string => s.replace(/\s+/g, ' ').trim()

describe('captions from a recording', () => {
  it('cuts at sentence ends and keeps the times of the words', () => {
    const text = 'We measured the first result here. Then Dr. Smith repeated it 3.5 times, and it held.'
    const s = toSentences(alignWords(text, timed(text), 10_000))
    expect(s.map((x) => x.text)).toEqual(['We measured the first result here.', 'Then Dr. Smith repeated it 3.5 times, and it held.'])
    expect([s[0].t0, s[0].t1, s[1].t0]).toEqual([10_000, 12_300, 12_400])
    expect(s.every((x) => x.closed)).toBe(true)
  })
  it('keeps punctuation that the time stamps leave out', () => {
    const text = 'So, "this works" (mostly), right?'
    const words = timed('So this works mostly right')
    expect(toSentences(alignWords(text, words, 0))[0].text).toBe(text)
  })
  it('works without spaces', () => {
    const text = '今天讨论矩阵的特征值。接下来看一个例子，它很简单。'
    const s = toSentences(alignWords(text, timed(text, /[\u3400-\u9fff]/g), 0))
    expect(s.map((x) => x.text)).toEqual(['今天讨论矩阵的特征值。', '接下来看一个例子，它很简单。'])
  })
  it('divides endless sentences and never loses a word', () => {
    const text = Array.from({ length: 200 }, (_, i) => `word${i}${i % 17 === 9 ? ',' : ''}`).join(' ')
    const s = toSentences(alignWords(text, timed(text), 0))
    expect(bare(s.map((x) => x.text).join(' '))).toBe(text)
    expect(Math.max(...s.map((x) => x.t1 - x.t0))).toBeLessThanOrEqual(12_000)
    expect(s[s.length - 1].closed).toBe(false)
  })
  it('joins a very short sentence to the one that follows at once', () => {
    const w = (text: string, t0: number): TimedWord => ({ text, t0, t1: t0 + 300 })
    const near = [w('Okay.', 0), w(' Let', 400), w(' us', 700), w(' start.', 1000)]
    expect(toSentences(near)).toHaveLength(1)
    expect(toSentences([near[0], ...near.slice(1).map((x) => ({ ...x, t0: x.t0 + 3000, t1: x.t1 + 3000 }))])).toHaveLength(2)
  })
})

describe('widePunctuation', () => {
  it('gives Chinese its own punctuation and leaves numbers alone', () => {
    expect(widePunctuation('结果是3.5,不是4,对吗?好的.')).toBe('结果是3.5,不是4,对吗？好的。')
    expect(widePunctuation('如果一个矩阵, 乘以向量.')).toBe('如果一个矩阵，乘以向量。')
    expect(widePunctuation('Hello, world.')).toBe('Hello, world.')
  })
})
