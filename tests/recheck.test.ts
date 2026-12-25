import { describe, expect, it } from 'vitest'
import { recheckSpeakers, type Spoken } from '../src/engine/recheck'

const unit = (...v: number[]): Float32Array => Float32Array.from(v, (x) => x / Math.hypot(...v))
const ANNA = unit(1, 0.1, 0)
const BEN = unit(0.1, 1, 0)
/** Consecutive captions of 4 s, each with its actual voice and the attributed speaker. */
function scene(list: [Float32Array, number, Partial<Spoken>?][]): { captions: Spoken[]; voice: (t0: number, t1: number) => Promise<Float32Array> } {
  const captions = list.map(([, spk, more], i) => ({ t0: i * 5000, t1: i * 5000 + 4000, spk, ...more }))
  return { captions, voice: async (t0, t1) => list[Math.floor((t0 + t1) / 2 / 5000)][0] }
}
const run = async (list: Parameters<typeof scene>[0]): Promise<[number, number][]> => {
  const { captions, voice } = scene(list)
  return [...(await recheckSpeakers(captions, voice))]
}

describe('final speaker verification', () => {
  it('corrects early captions of a speaker detected later', async () =>
    expect(await run([[ANNA, 1], [BEN, 1], [ANNA, 1], [ANNA, 1], [BEN, 2], [BEN, 2]])).toEqual([[1, 2]]))
  it('changes nothing if all attributions are correct', async () => expect(await run([[ANNA, 1], [BEN, 2], [ANNA, 1], [BEN, 2]])).toEqual([]))
  it('ignores voices with no match or an ambiguous one', async () => {
    expect(await run([[ANNA, 1], [ANNA, 1], [BEN, 2], [BEN, 2], [unit(0, 0, 1), 0], [unit(1, 1, 0), 0], [unit(1, 1, 0), 1]])).toEqual([])
  })
  it('identifies an unknown voice only with a strong match', async () => expect(await run([[ANNA, 1], [BEN, 2], [BEN, 0]])).toEqual([[2, 2]]))
  it('ignores short captions and overlapping speech', async () =>
    expect(await run([[ANNA, 1], [ANNA, 1], [BEN, 2], [BEN, 1, { mixed: true }], [BEN, 1, { t1: 21500 }]])).toEqual([]))
  it('samples two captions per speaker and block, and more only after a mismatch', async () => {
    const { captions, voice } = scene([...Array(10).fill([ANNA, 1]), ...Array(2).fill([BEN, 2]), ...Array(12).fill([ANNA, 1])] as [Float32Array, number][])
    let heard = 0
    const changes = await recheckSpeakers(captions, (a, b) => (heard++, voice(a, b)))
    expect([changes.size, heard]).toEqual([0, 6])
  })
  it('skips verification for a single speaker', async () => {
    let heard = 0
    await recheckSpeakers([{ t0: 0, t1: 5000, spk: 1 }, { t0: 5000, t1: 9000, spk: 1 }], async () => (heard++, ANNA))
    expect(heard).toBe(0)
  })
})
