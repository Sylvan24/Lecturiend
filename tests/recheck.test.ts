import { describe, expect, it } from 'vitest'
import { recheckSpeakers, type Spoken } from '../src/engine/recheck'

const unit = (...v: number[]): Float32Array => Float32Array.from(v, (x) => x / Math.hypot(...v))
const ANNA = unit(1, 0.1, 0)
const BEN = unit(0.1, 1, 0)
/** Captions of 4 s, one after the other, each with the voice that is really heard and the speaker it was given. */
function scene(list: [Float32Array, number, Partial<Spoken>?][]): { captions: Spoken[]; voice: (t0: number, t1: number) => Promise<Float32Array> } {
  const captions = list.map(([, spk, more], i) => ({ t0: i * 5000, t1: i * 5000 + 4000, spk, ...more }))
  return { captions, voice: async (t0, t1) => list[Math.floor((t0 + t1) / 2 / 5000)][0] }
}
const run = async (list: Parameters<typeof scene>[0]): Promise<[number, number][]> => {
  const { captions, voice } = scene(list)
  return [...(await recheckSpeakers(captions, voice))]
}

describe('speakers compared once more at the end', () => {
  it('gives early captions of a latecomer back', async () =>
    expect(await run([[ANNA, 1], [BEN, 1], [ANNA, 1], [ANNA, 1], [BEN, 2], [BEN, 2]])).toEqual([[1, 2]]))
  it('changes nothing when everybody is right', async () => expect(await run([[ANNA, 1], [BEN, 2], [ANNA, 1], [BEN, 2]])).toEqual([]))
  it('leaves a voice alone that is like nobody or like both', async () => {
    expect(await run([[ANNA, 1], [ANNA, 1], [BEN, 2], [BEN, 2], [unit(0, 0, 1), 0], [unit(1, 1, 0), 0], [unit(1, 1, 0), 1]])).toEqual([])
  })
  it('names an unknown voice only when it is surely somebody', async () => expect(await run([[ANNA, 1], [BEN, 2], [BEN, 0]])).toEqual([[2, 2]]))
  it('does not judge short captions or people talking at once', async () =>
    expect(await run([[ANNA, 1], [ANNA, 1], [BEN, 2], [BEN, 1, { mixed: true }], [BEN, 1, { t1: 21500 }]])).toEqual([]))
  it('hears two captions of a person in a minute and the others only on suspicion', async () => {
    const { captions, voice } = scene([...Array(10).fill([ANNA, 1]), ...Array(2).fill([BEN, 2]), ...Array(12).fill([ANNA, 1])] as [Float32Array, number][])
    let heard = 0
    const changes = await recheckSpeakers(captions, (a, b) => (heard++, voice(a, b)))
    expect([changes.size, heard]).toEqual([0, 6])
  })
  it('does not listen at all with a single speaker', async () => {
    let heard = 0
    await recheckSpeakers([{ t0: 0, t1: 5000, spk: 1 }, { t0: 5000, t1: 9000, spk: 1 }], async () => (heard++, ANNA))
    expect(heard).toBe(0)
  })
})
