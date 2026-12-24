import { describe, expect, it } from 'vitest'
import { mergeTranscripts } from '../src/main/merge'
import { units } from '../src/engine/text'
import type { Segment } from '../src/shared/types'

const seg = (id: number, t0: number, t1: number, src: string, more: Partial<Segment> = {}): Segment => ({ id, t0, t1, src, tgt: `[${src}]`, done: true, ...more })
const texts = (all: Segment[]): string[] => all.map((s) => s.src)

describe('a second transcript', () => {
  it('replaces the first one where nothing was changed', () => {
    const m = mergeTranscripts([seg(1, 0, 2000, 'the eigen value'), seg(2, 2000, 4000, 'is real')], [seg(1, 0, 4000, 'The eigenvalue is real.')])
    expect(texts(m.segments)).toEqual(['The eigenvalue is real.'])
  })
  it('keeps a corrected caption word for word, with its time, and replaces its neighbours', () => {
    const old = [seg(1, 0, 2000, 'hello every body'), seg(2, 2400, 4000, 'Corrected by hand', { edited: 1 }), seg(3, 4400, 6000, 'see you to morrow')]
    const m = mergeTranscripts(old, [seg(1, 0, 2000, 'Hello, everybody.'), seg(2, 2400, 4000, 'Wrong again.'), seg(3, 4400, 6000, 'See you tomorrow.')])
    expect(texts(m.segments)).toEqual(['Hello, everybody.', 'Corrected by hand', 'See you tomorrow.'])
    expect(m.segments[1]).toMatchObject({ t0: 2400, t1: 4000, edited: 1, tgt: '[Corrected by hand]' })
    expect(m.segments.map((s) => s.id)).toEqual([1, 2, 3])
  })
  it('neither doubles nor loses words where a correction ends inside a new caption', () => {
    const old = [seg(1, 0, 2000, 'one two'), seg(2, 2000, 4000, 'three FOUR', { edited: 2 }), seg(3, 4000, 6000, 'five six'), seg(4, 6500, 8000, 'seven')]
    const m = mergeTranscripts(old, [seg(1, 0, 3000, 'One two three'), seg(2, 3000, 6000, 'four five six.'), seg(3, 6500, 8000, 'Seven!')])
    expect(units(texts(m.segments).join(' ').toLowerCase())).toEqual(['one', 'two', 'three', 'four', 'five', 'six', 'seven'])
    expect(m.segments.at(-1)!.src).toBe('Seven!')
  })
  it('does not take a cut for common when a word changed sides', () => {
    const old = [seg(1, 0, 2000, 'we stop so', { edited: 1 }), seg(2, 2050, 4000, 'next week')]
    const m = mergeTranscripts(old, [seg(1, 0, 1900, 'We stop.'), seg(2, 1900, 4000, 'So next week.')])
    expect(texts(m.segments)).toEqual(['we stop so', 'next week'])
  })
  it('keeps the old text where the new one lacks words, and adds what the old one lacked', () => {
    const old = [seg(1, 0, 3000, 'a b c d e f'), seg(2, 9000, 11_000, 'the end')]
    const m = mergeTranscripts(old, [seg(1, 0, 1000, 'a'), seg(2, 5000, 7000, 'was missing'), seg(3, 9000, 11_000, 'The end.')])
    expect(texts(m.segments)).toEqual(['a b c d e f', 'was missing', 'The end.'])
    expect(mergeTranscripts(old, []).segments).toHaveLength(2)
  })
  it('keeps the people the user named', () => {
    const old = [seg(1, 0, 4000, 'a', { spk: 1 }), seg(2, 5000, 9000, 'b', { spk: 2 }), seg(3, 10_000, 12_000, 'c', { spk: 1 })]
    // The new pass numbers them differently and splits the second in two.
    const fresh = [seg(1, 0, 4000, 'A', { spk: 7 }), seg(2, 5000, 7000, 'B', { spk: 1 }), seg(3, 7000, 9000, 'b', { spk: 3 }), seg(4, 10_000, 12_000, 'C', { spk: 7 })]
    expect(mergeTranscripts(old, fresh, new Set([1, 2])).segments.map((s) => s.spk)).toEqual([1, 2, 2, 1])
    expect(mergeTranscripts(old, fresh).segments.map((s) => s.spk)).toEqual([1, 2, 3, 1])
    // It takes both for one person: the one who would disappear stays.
    const one = fresh.map((s) => ({ ...s, spk: 1 }))
    expect(mergeTranscripts(old, one, new Set([1, 2])).segments.map((s) => s.spk)).toEqual([1, 2, 2, 1])
  })
  it('keeps a speaker the user gave to a single caption, but takes the better words', () => {
    const old = [seg(1, 0, 2000, 'yes', { spk: 1 }), seg(2, 2500, 4000, 'no', { spk: 2, edited: 4 }), seg(3, 4500, 9000, 'well', { spk: 1 })]
    const m = mergeTranscripts(old, [seg(1, 0, 2000, 'Yes.', { spk: 1 }), seg(2, 2500, 4000, 'No.', { spk: 1 }), seg(3, 4500, 9000, 'Well.', { spk: 1 })])
    expect(m.segments.map((s) => [s.src, s.spk, s.edited])).toEqual([['Yes.', 1, 0], ['No.', 2, 4], ['Well.', 1, 0]])
  })
  it('holds its promises on random transcripts', () => {
    let seed = 7
    const rnd = (n: number): number => (seed = (seed * 48271) % 2147483647) % n
    for (let round = 0; round < 300; round++) {
      const say = Array.from({ length: 40 }, (_, i) => ({ w: `w${i}`, t0: i * 500 + rnd(150), t1: i * 500 + 350 }))
      const cut = (edit: boolean): Segment[] => {
        const out: Segment[] = []
        for (let i = 0; i < say.length; ) {
          const n = Math.min(say.length - i, 1 + rnd(7))
          const part = say.slice(i, i + n)
          out.push(seg(out.length + 1, part[0].t0 - rnd(80), part[n - 1].t1 + rnd(80), part.map((x) => x.w).join(' '), edit && !rnd(4) ? { edited: 1 } : {}))
          i += n
        }
        return out
      }
      const old = cut(true)
      const m = mergeTranscripts(old, cut(false))
      expect(units(texts(m.segments).join(' '))).toEqual(say.map((x) => x.w))
      for (const s of old.filter((x) => x.edited)) expect(m.segments.some((x) => x.src === s.src && x.t1 === s.t1 && x.edited === 1)).toBe(true)
      m.segments.slice(1).forEach((s, i) => expect(s.t0).toBeGreaterThanOrEqual(m.segments[i].t0))
    }
  })
})
