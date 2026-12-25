import { SAME_VOICE, similarity } from './voiceprint'

/** A caption as required by the voice model. */
export interface Spoken {
  t0: number
  t1: number
  spk?: number
  mixed?: boolean
}

/** Shorter captions do not characterize a voice reliably. */
const MIN_MS = 2000
/** Audio used for the initial comparison, and for the detailed one that follows a mismatch. */
const FIRST_MS = 3000
const SECOND_MS = 8000
/** Minimum similarity advantage of another speaker, and minimum absolute similarity. */
const MARGIN = 0.15
const ALIKE = 0.4
const ROUNDS = 3
/** Block length of the speaker model for files, see `diarizer.ts`. */
const BLOCK_MS = 60_000
const SAMPLES = 2

/**
 * Verifies speaker attributions after the whole recording has been processed.
 *
 * Speakers are detected while a file is read, so a person who initially says little may be mistaken for another one. Each
 * voice is averaged over all of its captions, and every caption is compared with these averages.
 *
 * @param voice returns the voiceprint of a section of the recording, or null
 * @returns the captions, by index, that belong to a different speaker
 */
export async function recheckSpeakers(captions: Spoken[], voice: (t0: number, t1: number) => Promise<Float32Array | null>): Promise<Map<number, number>> {
  const who = captions.map((c) => c.spk ?? 0)
  const changes = new Map<number, number>()
  if (new Set(who.filter(Boolean)).size < 2) return changes
  const middle = (c: Spoken, ms: number): [number, number] => {
    const half = Math.min(ms, c.t1 - c.t0) / 2
    const at = (c.t0 + c.t1) / 2
    return [at - half, at + half]
  }
  const usable = captions.flatMap((c, i) => (!c.mixed && c.t1 - c.t0 >= MIN_MS ? [i] : []))
  const prints = new Map<number, Float32Array>()
  const hear = async (list: number[]): Promise<void> => {
    for (const i of list) {
      const v = prints.has(i) ? null : await voice(...middle(captions[i], FIRST_MS))
      if (v) prints.set(i, v)
    }
  }
  // Almost all attributions are correct, so two captions per speaker and block are sampled. A detailed comparison of
  // all captions of a speaker runs only if one of the samples matches another voice better.
  const groups = new Map<string, number[]>()
  for (const i of usable) {
    const key = `${Math.floor(captions[i].t0 / BLOCK_MS)} ${who[i]}`
    groups.set(key, [...(groups.get(key) ?? []), i])
  }
  const length = (i: number): number => captions[i].t1 - captions[i].t0
  await hear([...groups.values()].flatMap((g) => (who[g[0]] ? g.sort((a, b) => length(b) - length(a)).slice(0, SAMPLES) : g)))
  const means = average(prints, who, captions)
  const suspects = new Set([...prints].filter(([i, v]) => closest(v, who[i], means, 0)).map(([i]) => who[i]))
  await hear(usable.filter((i) => suspects.has(who[i])))
  const confirmed = new Set<number>()
  for (let round = 0; round < ROUNDS; round++) {
    const means = average(prints, who, captions)
    const moves: [number, number][] = []
    for (const i of prints.keys()) {
      let to = closest(prints.get(i)!, who[i], means)
      if (to && !confirmed.has(i)) {
        confirmed.add(i)
        const longer = captions[i].t1 - captions[i].t0 > FIRST_MS ? await voice(...middle(captions[i], SECOND_MS)) : null
        if (longer) {
          prints.set(i, longer)
          to = closest(longer, who[i], means)
        }
      }
      if (to) moves.push([i, to])
    }
    if (!moves.length) break
    for (const [i, to] of moves) who[i] = to
  }
  captions.forEach((c, i) => who[i] !== (c.spk ?? 0) && changes.set(i, who[i]))
  return changes
}

function average(prints: Map<number, Float32Array>, who: number[], captions: Spoken[]): Map<number, Float32Array> {
  const sums = new Map<number, Float32Array>()
  for (const [i, v] of prints) {
    if (!who[i]) continue
    const sum = sums.get(who[i]) ?? new Float32Array(v.length)
    const weight = Math.min(SECOND_MS, captions[i].t1 - captions[i].t0)
    v.forEach((x, k) => (sum[k] += x * weight))
    sums.set(who[i], sum)
  }
  for (const v of sums.values()) {
    const n = Math.hypot(...v) || 1
    v.forEach((x, k) => (v[k] = x / n))
  }
  return sums
}

/**
 * Returns the speaker whose voice matches clearly better than `own`, or 0. Unattributed captions require a stronger
 * match.
 */
function closest(v: Float32Array, own: number, means: Map<number, Float32Array>, margin = MARGIN): number {
  const ranked = [...means].map(([id, m]) => ({ id, like: similarity(v, m) })).sort((a, b) => b.like - a.like)
  const [best, next] = ranked
  if (!best || best.id === own) return 0
  const rival = own ? (ranked.find((x) => x.id === own)?.like ?? -1) : (next?.like ?? -1)
  return best.like >= (own ? ALIKE : SAME_VOICE) && best.like - rival >= margin ? best.id : 0
}
