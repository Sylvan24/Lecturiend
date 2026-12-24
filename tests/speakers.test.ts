import { describe, expect, it } from 'vitest'
import { Diarizer, speakerOf } from '../src/engine/diarizer'
import { DEFAULT_TRACKER, matchSpeakers, soloParts, SpeakerTracker, type Turn } from '../src/engine/speakers'
import { likelyTeacher } from '../src/shared/speakers'

const turn = (a: number, b: number, speakerId: number): Turn => ({ t0Ms: a, t1Ms: b, speakerId })

/** Stand-in for the model: the sample value is the voice; numbers follow first appearance. */
const model = async (pcm: Float32Array): Promise<Turn[]> => {
  const order: number[] = []
  const out: Turn[] = []
  for (let i = 0; i < pcm.length; i += 160) {
    const v = pcm[i]
    if (!v) continue
    if (!order.includes(v)) order.push(v)
    const id = order.indexOf(v) + 1
    const last = out.at(-1)
    if (last?.speakerId === id && last.t1Ms === i / 16) last.t1Ms += 10
    else out.push(turn(i / 16, i / 16 + 10, id))
  }
  return out
}
const say = (...parts: [voice: number, ms: number][]): Float32Array =>
  Float32Array.from(parts.flatMap(([v, ms]) => Array<number>(ms * 16).fill(v)))

describe('speaker tracking', () => {
  it('keeps numbers across blocks although the model starts over each time', async () => {
    const t = new SpeakerTracker(model)
    const a = await t.track(say([0.1, 4000], [0.2, 4000]), 0, 0)
    expect(a.map((x) => x.speakerId)).toEqual([1, 2])
    const b = await t.track(say([0.2, 3000], [0.3, 4000], [0.1, 1000]), 8000, 8000)
    expect(b.map((x) => x.speakerId)).toEqual([2, 3, 1])
    expect(b[1]).toMatchObject({ t0Ms: 11_000, t1Ms: 15_000 })
  })
  it('does not invent a person for a sound that is too short', async () => {
    const t = new SpeakerTracker(model)
    await t.track(say([0.1, 5000]), 0, 0)
    expect((await t.track(say([0.4, 700], [0.1, 3000]), 5000, 5000)).map((x) => x.speakerId)).toEqual([0, 1])
  })
  it('recognises seeded voices and numbers strangers after them', async () => {
    const t = new SpeakerTracker(model)
    t.seed([{ id: 3, pcm: say([0.7, 4000]), score: 4000 }])
    expect((await t.track(say([0.5, 3000], [0.7, 3000]), 0, 0)).map((x) => x.speakerId)).toEqual([4, 3])
  })
  it('never gives a remembered name on the word of one model alone', async () => {
    // The voice model hears a difference that the diarizer does not.
    const voices: Record<string, number[]> = { '0.7': [1, 0], '0.5': [0, 1] }
    const embed = (p: Float32Array): Float32Array => Float32Array.from(voices[p[0].toFixed(1)])
    const fooled = async (p: Float32Array): Promise<Turn[]> => (await model(p)).map((x) => ({ ...x, speakerId: 1 }))
    const t = new SpeakerTracker(fooled, { embed })
    t.seed([{ id: 1, pcm: say([0.7, 4000]), score: 4000, enrolled: true }])
    expect((await t.track(say([0.5, 5000]), 0, 0)).map((x) => x.speakerId)).toEqual([2])
  })
  it('unites two numbers once better samples show the same voice', async () => {
    const merges: number[][] = []
    // Short samples are unlike anything, longer ones are recognised.
    const embed = (p: Float32Array): Float32Array => Float32Array.from(p.length < 48_000 ? [0, 1] : [1, 0])
    const t = new SpeakerTracker(model, { embed, onMerge: (a, b) => merges.push([a, b]) })
    t.seed([{ id: 1, pcm: say([0.7, 4000]), score: 4000, enrolled: true }])
    expect((await t.track(say([0.5, 2500]), 0, 0)).map((x) => x.speakerId)).toEqual([2])
    await t.track(say([0.5, 5000]), 2500, 2500)
    expect(merges).toEqual([[2, 1]])
    expect(t.current(2)).toBe(1)
  })
  it('doubts the model when a newcomer sounds unlike the person it names', async () => {
    // The model takes everybody for the known speaker; the second model hears the difference in loudness.
    const all = async (p: Float32Array): Promise<Turn[]> => [{ t0Ms: 0, t1Ms: p.length / 16, speakerId: 1 }]
    const embed = (p: Float32Array): Float32Array => Float32Array.from(Math.max(...p.subarray(0, 100)) > 0.6 ? [1, 0] : [0, 1])
    for (const check of [false, true]) {
      const t = new SpeakerTracker(all, { embed }, { ...DEFAULT_TRACKER, check })
      t.seed([{ id: 1, pcm: say([0.7, 8000]), score: 8000 }])
      expect((await t.track(say([0.7, 5000]), 0, 0)).map((x) => x.speakerId)).toEqual([1])
      expect((await t.track(say([0.5, 5000]), 5000, 5000)).map((x) => x.speakerId)).toEqual([check ? 2 : 1])
    }
  })
  it('keeps the speakers of a whole file, because its captions may come much later', async () => {
    const tracker = { track: async (_: unknown, __: number, fresh: number) => [turn(fresh, fresh + 1000, 1)], current: (id: number) => id }
    for (const file of [true, false]) {
      const d = new (Diarizer as any)({}, tracker, { file, startMs: 0, slice: async () => new Float32Array(1) })
      for (let i = 0; i < 6; i++) await d.advance(60_000, true)
      expect(d.turns[0].t0Ms).toBe(file ? 0 : 240_000)
    }
  })
  it('finds undisturbed speech', () => {
    expect(soloParts([turn(0, 1000, 1), turn(400, 600, 2)], 1)).toEqual([{ t0Ms: 0, t1Ms: 400 }, { t0Ms: 600, t1Ms: 1000 }])
  })
  it('gives each number to one speaker only', () => {
    const m = matchSpeakers([turn(0, 1000, 1), turn(1400, 1700, 1)], [{ id: 8, a: 0, b: 1000 }, { id: 9, a: 1400, b: 2400 }])
    expect([...m]).toEqual([[1, 8]])
  })
  it('labels captions and marks overlapping talk', () => {
    expect(speakerOf([turn(0, 3000, 1), turn(1000, 2500, 2)], 0, 3000)).toEqual({ spk: 1, mixed: true })
    expect(speakerOf([turn(0, 3000, 1), turn(2800, 5000, 2)], 0, 3000)).toEqual({ spk: 1, mixed: false })
    expect(speakerOf([], 0, 3000)).toEqual({ spk: 0, mixed: false })
  })
  it('suggests a teacher only after enough one-sided talking', () => {
    const sp = [1, 2].map((id) => ({ id, no: id, name: '', role: null, personId: null, hasSample: false }))
    const seg = (id: number, spk: number, ms: number) => ({ id, t0: 0, t1: ms, src: '', tgt: '', done: true, spk })
    expect(likelyTeacher(sp, [seg(1, 1, 30_000)])).toBeNull()
    expect(likelyTeacher(sp, [seg(1, 1, 200_000), seg(2, 2, 30_000)])).toBe(1)
  })
})
