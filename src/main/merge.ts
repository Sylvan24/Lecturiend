import { units } from '../engine/text'
import type { Segment } from '../shared/types'

/** User edits of a caption, stored as a bit mask in the database. */
export const EDITED_SRC = 1
export const EDITED_TGT = 2
export const EDITED_SPK = 4
const EDITED_TEXT = EDITED_SRC | EDITED_TGT

/** Maximum distance between two cuts that may be identical. */
const NEAR_MS = 150
/** Duration of common silence above which the words around a cut need not be compared. */
const SILENCE_MS = 300

export interface Merged {
  segments: Segment[]
  /** New speaker numbers mapped to those of the merged transcript. */
  speakers: Map<number, number>
  /**
   * Number of captions taken from the new transcript, kept because of user edits in or around them, and kept because
   * the new text is incomplete.
   */
  taken: number
  protected: number
  fallback: number
}

const words = (s: Segment | undefined): string[] => (s ? units(s.src.toLowerCase()) : [])
const span = (a: Segment, b: Segment): number => Math.max(0, Math.min(a.t1, b.t1) - Math.max(a.t0, b.t0))

/** Silence before caption i as an interval; unbounded at both ends of the recording. */
function gap(all: Segment[], i: number): [number, number] {
  const a = i > 0 ? all[i - 1].t1 : -Infinity
  const b = i < all.length ? all[i].t0 : Infinity
  return a <= b ? [a, b] : [b, a]
}

/** Both transcripts are cut here, between the same two words. */
function isSeam(old: Segment[], i: number, fresh: Segment[], j: number): boolean {
  const [a0, a1] = gap(old, i)
  const [b0, b1] = gap(fresh, j)
  const common = Math.min(a1, b1) - Math.max(a0, b0)
  if (common < -NEAR_MS) return false
  if (common >= SILENCE_MS) return true
  // Otherwise a word could be on the left side in one transcript and on the right side in the other, and be lost or
  // duplicated.
  const before = [words(old[i - 1]).at(-1), words(fresh[j - 1]).at(-1)]
  const after = [words(old[i])[0], words(fresh[j])[0]]
  return (before[0] !== undefined && before[0] === before[1]) || (after[0] !== undefined && after[0] === after[1])
}

function seams(old: Segment[], fresh: Segment[]): [number, number][] {
  const out: [number, number][] = [[0, 0]]
  let j = 0
  for (let i = 0; i <= old.length; i++) {
    const [, end] = gap(old, i)
    for (let k = j; k <= fresh.length; k++) {
      if (k > 0 && fresh[k - 1].t1 > end + NEAR_MS && i < old.length) break
      if ((i || k) && isSeam(old, i, fresh, k)) {
        out.push([i, k])
        j = k
      }
    }
  }
  out.push([old.length, fresh.length])
  return out
}

/** Maps new speakers to old ones. `fixed` contains speakers named or merged by the user, which must be preserved. */
function matchSpeakers(old: Segment[], fresh: Segment[], fixed: Set<number>): { map: Map<number, number>; lost: Set<number> } {
  const common = new Map<string, number>()
  let i = 0
  for (const f of fresh) {
    while (i < old.length && old[i].t1 <= f.t0) i++
    for (let k = i; f.spk && k < old.length && old[k].t0 < f.t1; k++) {
      if (old[k].spk) common.set(`${f.spk} ${old[k].spk}`, (common.get(`${f.spk} ${old[k].spk}`) ?? 0) + span(old[k], f))
    }
  }
  const pairs = [...common].map(([key, ms]) => [...key.split(' ').map(Number), ms]).sort((a, b) => b[2] - a[2])
  const map = new Map<number, number>()
  const used = new Set<number>()
  for (const [n, o] of pairs) {
    if (map.has(n) || used.has(o)) continue
    map.set(n, o)
    used.add(o)
  }
  const ids = [...new Set(fresh.map((f) => f.spk).filter((n): n is number => !!n))]
  let next = Math.max(0, ...old.map((s) => s.spk ?? 0), ...fixed) + 1
  for (const n of ids) {
    if (map.has(n)) continue
    // Two new voices within a speaker that the user named or merged remain that speaker.
    const [, o] = pairs.find(([x]) => x === n) ?? []
    map.set(n, o && fixed.has(o) ? o : next++)
  }
  return { map, lost: new Set([...fixed].filter((o) => ![...map.values()].includes(o))) }
}

/**
 * Replaces a transcript with a new one of the same recording while preserving user edits.
 *
 * Both transcripts are divided at positions where they are cut between the same two words. Each section is then taken
 * entirely from one of them, so no word is lost or duplicated at a boundary and no translation has to be repeated. A
 * section that contains a user edit is always taken from the old transcript.
 */
export function mergeTranscripts(old: Segment[], fresh: Segment[], fixed: Set<number> = new Set()): Merged {
  const byTime = (a: Segment, b: Segment): number => a.t0 - b.t0 || a.id - b.id
  old = [...old].sort(byTime)
  fresh = fresh.filter((s) => units(s.src).length).sort(byTime)
  const { map, lost } = matchSpeakers(old, fresh, fixed)
  const speakerOf = (f: Segment): Pick<Segment, 'spk' | 'edited'> => {
    let best: Segment | undefined
    for (const o of old) {
      if (o.t0 >= f.t1) break
      if (span(o, f) > (best ? span(best, f) : 0)) best = o
    }
    const half = best && span(best, f) * 2 >= f.t1 - f.t0
    if (half && (best!.edited ?? 0) & EDITED_SPK) return { spk: best!.spk, edited: EDITED_SPK }
    if (half && best!.spk && lost.has(best!.spk)) return { spk: best!.spk }
    return { spk: f.spk ? map.get(f.spk) : (f.spk ?? undefined) }
  }
  const result: Merged = { segments: [], speakers: map, taken: 0, protected: 0, fallback: 0 }
  const cuts = seams(old, fresh)
  for (let k = 1; k < cuts.length; k++) {
    const was = old.slice(cuts[k - 1][0], cuts[k][0])
    const now = fresh.slice(cuts[k - 1][1], cuts[k][1])
    const count = (all: Segment[]): number => all.reduce((n, s) => n + units(s.src).length, 0)
    if (was.some((s) => (s.edited ?? 0) & EDITED_TEXT)) {
      result.protected += was.length
      result.segments.push(...was)
    } else if (was.length && count(now) * 2 < count(was)) {
      result.fallback += was.length
      result.segments.push(...was)
    } else {
      result.taken += now.length
      result.segments.push(...now.map((s) => ({ ...s, edited: 0, ...speakerOf(s) })))
    }
  }
  let end = 0
  result.segments = result.segments.map((s, i) => {
    const t0 = Math.max(s.t0, Math.min(end, s.t0 + NEAR_MS))
    end = s.t1
    return { ...s, id: i + 1, t0: Math.min(t0, s.t1) }
  })
  return result
}
