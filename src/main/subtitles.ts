import type { Segment } from '../shared/types'

/** A subtitle cue with its display time and lines. */
export interface Cue {
  t0: number
  t1: number
  segment: Segment
  /** First cue of its caption. */
  first: boolean
  lines: string[]
  /** Number of texts displayed simultaneously; viewers read one of them. */
  languages: number
}

/** Maximum line width: 42 Latin or 21 Chinese characters, which fits any screen. */
const LINE = 42
const LINES = 2
/** Reading speed in Latin characters per second; a Chinese character counts as two. */
const READ_PER_S = 18
const MIN_CUE_MS = 1000
/** Maximum time a cue remains visible after the speech has ended, if no other cue follows. */
const LINGER_MS = 1500

const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/
const CLOSING = /^[\p{Pe}\p{Pf}.,!?;:%。，、！？；：…]/u
const OPENING = /[\p{Ps}\p{Pi}]$/u

const width = (s: string): number => {
  let n = 0
  for (const c of s) n += WIDE.test(c) ? 2 : 1
  return n
}

/** Possible break positions with a preference: after a sentence, after a clause, or between words. */
function breaks(text: string): { at: number; cost: number }[] {
  const out: { at: number; cost: number }[] = []
  for (let i = 1; i < text.length; i++) {
    const a = text[i - 1]
    const b = text[i]
    if (/\s/.test(b) || CLOSING.test(b) || OPENING.test(a)) continue
    const space = /\s/.test(a)
    if (!space && !WIDE.test(a) && !WIDE.test(b)) continue
    const before = text.slice(0, i).trimEnd().at(-1) ?? ''
    out.push({ at: i, cost: /[.?!。？！]/.test(before) ? 0 : /[,;:，、；：]/.test(before) ? 3 : space ? 9 : 11 })
  }
  return out
}

/** Divides text into n parts of similar width. Their concatenation equals the original text. */
export function divide(text: string, n: number): string[] {
  if (n < 2) return [text]
  const total = width(text)
  const all = breaks(text)
  const cuts: number[] = []
  for (let k = 1; k < n; k++) {
    const goal = (total * k) / n
    let best = -1
    let least = Infinity
    for (const { at, cost } of all) {
      if (at <= (cuts.at(-1) ?? 0)) continue
      // A deviation of one third of a part is weighted like a break inside a clause.
      const c = cost + (Math.abs(width(text.slice(0, at)) - goal) / (total / n)) * 27
      if (c < least) {
        least = c
        best = at
      }
    }
    if (best > 0) cuts.push(best)
  }
  return [0, ...cuts].map((c, i) => text.slice(c, cuts[i] ?? text.length))
}

/** Breaks text into lines of at most LINE characters where possible. */
export function wrap(text: string): string[] {
  const t = text.trim()
  for (let n = Math.ceil(width(t) / LINE); ; n++) {
    const parts = divide(t, n).map((x) => x.trim())
    if (parts.every((x) => width(x) <= LINE) || parts.length < n || n > width(t) / LINE + 3) return parts.filter(Boolean)
  }
}

/** Builds subtitles that can be read within their display time. Text is never omitted or shortened. */
export function toCues(segments: Segment[], texts: (s: Segment) => string[]): Cue[] {
  const cues = segments.flatMap((s): Cue[] => {
    const shown = texts(s)
    const length = Math.max(s.t1 - s.t0, 300)
    // Line breaks waste some space, so the calculation assumes lines that are not completely filled.
    const wanted = Math.max(...shown.map((t) => Math.ceil(width(t) / (LINE * LINES * 0.92))))
    const n = Math.max(1, Math.min(wanted, Math.floor(length / MIN_CUE_MS)))
    const parts = shown.map((t) => divide(t, n))
    const count = Math.max(...parts.map((p) => p.length))
    const total = width(shown[0]) || 1
    let at = s.t0
    return Array.from({ length: count }, (_, i) => {
      const t0 = at
      at = i === count - 1 ? s.t0 + length : at + (length * width(parts[0][i] ?? '')) / total
      return { t0, t1: at, segment: s, first: i === 0, lines: parts.flatMap((p) => (p[i] ? wrap(p[i]) : [])), languages: shown.length }
    })
  })
  cues.forEach((c, i) => {
    const need = (width(c.lines.join('')) / READ_PER_S / c.languages) * 1000
    const next = cues[i + 1]?.t0 ?? Infinity
    const wish = Math.min(c.t0 + Math.max(need, MIN_CUE_MS), c.t1 + LINGER_MS)
    if (wish > c.t1) c.t1 = Math.max(c.t1, Math.min(wish, next))
  })
  return cues
}
