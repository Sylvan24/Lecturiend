import { CLAUSE_END, SENTENCE_END } from './text'

/** A word with its position in the recording. */
export interface TimedWord {
  /** Exact transcript text, including the preceding space. */
  text: string
  t0: number
  t1: number
}

export interface Sentence {
  text: string
  t0: number
  t1: number
  /** Ends with a full stop, question mark or exclamation mark. */
  closed: boolean
  words: TimedWord[]
}

const ABBREVIATION = /(?:^|\s)(?:mr|mrs|ms|dr|prof|st|vs|etc|e\.g|i\.e|eq|fig|no|vol|al|approx|dept|sec|ch|[a-z])\.$/i
/** Longer sentences are divided so that each caption can be read at a glance. */
const MAX_MS = 12_000
const MIN_PART_MS = 3000
/** Very short sentences such as "Okay." are merged with an immediately following sentence. */
const SHORT_MS = 1400
const JOIN_GAP_MS = 600

/** Restores the spaces and punctuation of the transcript between the recognized words. */
export function alignWords(text: string, words: { text: string; t0Ms: number; t1Ms: number }[], offsetMs: number): TimedWord[] {
  const out: TimedWord[] = []
  let at = 0
  for (const w of words) {
    const bare = w.text.trim()
    if (!bare) continue
    const i = text.indexOf(bare, at)
    if (i < 0) continue
    // Text between two words belongs to the later one, except for closing punctuation.
    const between = text.slice(at, i)
    const closing = /^[^\p{L}\p{N}\s"'“‘(]+/u.exec(between)?.[0] ?? ''
    if (closing && out.length) out[out.length - 1].text += closing
    out.push({ text: (out.length ? between.slice(closing.length) : between) + bare, t0: offsetMs + w.t0Ms, t1: offsetMs + Math.max(w.t0Ms, w.t1Ms) })
    at = i + bare.length
  }
  if (out.length) out[out.length - 1].text += text.slice(at).trimEnd()
  return out
}

/**
 * Transfers word timestamps from one model to the words of another. Equal words are aligned; words in between share
 * the time between their neighbors.
 */
export function retime(text: string, words: { text: string; t0Ms: number; t1Ms: number }[]): { text: string; t0Ms: number; t1Ms: number }[] {
  const split = (s: string): string[] => s.match(/[\u3400-\u9fff]|[^\s\u3400-\u9fff\p{P}](?:[^\s\u3400-\u9fff]*[^\s\u3400-\u9fff\p{P}])?/gu) ?? []
  const heard = words.flatMap((w) => {
    const parts = split(w.text)
    const each = (Math.max(w.t1Ms, w.t0Ms) - w.t0Ms) / Math.max(1, parts.length)
    return parts.map((p, i) => ({ key: p.toLowerCase(), t0Ms: w.t0Ms + i * each, t1Ms: w.t0Ms + (i + 1) * each }))
  })
  const said = split(text)
  if (!heard.length) return []
  // Edit distance, followed by backtracking along the cheapest path.
  const n = heard.length
  const cost = [Array.from({ length: n + 1 }, (_, j) => j)]
  said.forEach((s, i) => {
    const row = [i + 1]
    const up = cost[i]
    for (let j = 1; j <= n; j++) row.push(Math.min(up[j] + 1, row[j - 1] + 1, up[j - 1] + (s.toLowerCase() === heard[j - 1].key ? 0 : 1)))
    cost.push(row)
  })
  const at: (number | null)[] = said.map(() => null)
  for (let i = said.length, j = n; i > 0 && j > 0; ) {
    const same = said[i - 1].toLowerCase() === heard[j - 1].key
    if (cost[i][j] === cost[i - 1][j - 1] + (same ? 0 : 1)) at[--i] = --j
    else if (cost[i][j] === cost[i - 1][j] + 1) i--
    else j--
  }
  const out = said.map((s, i) => ({ text: s, t0Ms: at[i] === null ? NaN : heard[at[i]!].t0Ms, t1Ms: at[i] === null ? NaN : heard[at[i]!].t1Ms }))
  for (let i = 0; i < out.length; i++) {
    if (at[i] !== null) continue
    let end = i
    while (end < out.length && at[end] === null) end++
    const from = i ? out[i - 1].t1Ms : heard[0].t0Ms
    const to = Math.max(from, end < out.length ? out[end].t0Ms : heard[n - 1].t1Ms)
    for (let k = i; k < end; k++) Object.assign(out[k], { t0Ms: from + ((to - from) * (k - i)) / (end - i), t1Ms: from + ((to - from) * (k - i + 1)) / (end - i) })
    i = end
  }
  return out
}

const bareWord = (w: TimedWord): string => w.text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const middle = (w: TimedWord): number => (w.t0 + w.t1) / 2
/** Maximum time difference between two recognitions of the same word. */
const SAME_WORD_MS = 300

/**
 * Joins two independently recognized, overlapping segments: `a` is the remainder of the first one, `b` the second.
 * Words at the edge of a segment are the least reliable, so the transition is placed near the middle of the overlap, at a
 * word that occurs in both.
 */
export function joinWords(a: TimedWord[], b: TimedWord[]): TimedWord[] {
  if (!a.length || !b.length) return a.length ? a : b
  const seam = (Math.max(a[0].t0, b[0].t0) + a[a.length - 1].t1) / 2
  let best: [number, number] | null = null
  let away = Infinity
  for (const [i, x] of a.entries()) {
    const j = b.findIndex((y) => Math.abs(y.t0 - x.t0) <= SAME_WORD_MS && bareWord(y) !== '' && bareWord(y) === bareWord(x))
    const d = Math.abs(x.t0 - seam)
    if (j >= 0 && d < away) {
      best = [i, j]
      away = d
    }
  }
  const head = best ? a.slice(0, best[0] + 1) : a.filter((w) => middle(w) < seam)
  const tail = best ? b.slice(best[1] + 1) : b.filter((w) => middle(w) >= seam)
  // The first word of a segment has no preceding space.
  if (head.length && tail.length && /[a-z\d.,!?;:]$/i.test(head[head.length - 1].text) && /^[a-z\d]/i.test(tail[0].text)) {
    tail[0] = { ...tail[0], text: ' ' + tail[0].text }
  }
  return [...head, ...tail]
}

const joined = (w: TimedWord[]): string => w.map((x) => x.text).join('').replace(/\s+/g, ' ').trim()

/** Divides a long sentence at commas or, failing that, at the longest pauses. */
function divide(words: TimedWord[]): TimedWord[][] {
  const t0 = words[0].t0
  const t1 = words[words.length - 1].t1
  if (t1 - t0 <= MAX_MS || words.length < 4) return [words]
  const center = (t0 + t1) / 2
  let best = -1
  let score = -Infinity
  for (let i = 0; i < words.length - 1; i++) {
    if (words[i].t1 - t0 < MIN_PART_MS || t1 - words[i + 1].t0 < MIN_PART_MS) continue
    const gap = words[i + 1].t0 - words[i].t1
    const s = (CLAUSE_END.test(words[i].text) ? 2 : 0) + Math.min(gap, 800) / 400 - Math.abs(words[i].t1 - center) / 4000
    if (s > score) {
      score = s
      best = i
    }
  }
  if (best < 0) return [words]
  return [...divide(words.slice(0, best + 1)), ...divide(words.slice(best + 1))]
}

/** Builds captions from recognized words. Every word ends up in exactly one caption. */
export function toSentences(words: TimedWord[]): Sentence[] {
  const groups: TimedWord[][] = []
  let open: TimedWord[] = []
  words.forEach((w, i) => {
    open.push(w)
    const next = words[i + 1]
    if (next) {
      if (!SENTENCE_END.test(w.text) || ABBREVIATION.test(joined(open.slice(-6)))) return
      if (w.t1 - open[0].t0 < SHORT_MS && next.t0 - w.t1 < JOIN_GAP_MS) return
    }
    groups.push(open)
    open = []
  })
  return groups.flatMap(divide).map((g) => {
    const text = joined(g)
    return { text, t0: g[0].t0, t1: g[g.length - 1].t1, closed: SENTENCE_END.test(text), words: g }
  })
}
