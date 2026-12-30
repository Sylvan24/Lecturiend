import { CLAUSE_END, SENTENCE_END } from './text'

/**
 * Divides a continuous stream of recognized tokens into captions. Pure logic without I/O: it receives tokens and voice
 * activity and returns cuts.
 *
 * Order of preference: end of sentence, pause, clause (if too long), widest gap.
 */
export interface Tok {
  text: string
  /** Milliseconds on the session clock. */
  t0: number
  t1: number
  /** Confidence of the recognizer, 0 to 1. */
  p?: number
}

export interface Cut {
  text: string
  t0: number
  t1: number
  /** Start of the last spoken (non-punctuation) token. */
  lastT0: number
  /** Start of the next token if already known; limits the audio section. */
  nextT0: number | null
  /** Probability of the least certain word. */
  sure: number
  reason: 'sentence' | 'pause' | 'length' | 'flush' | 'probe'
}

export interface SegmenterOptions {
  minSentenceMs: number
  pauseMs: number
  maxMs: number
  minClauseMs: number
}

export const DEFAULT_SEGMENTER: SegmenterOptions = {
  minSentenceMs: 1400,
  pauseMs: 640,
  maxMs: 12000,
  minClauseMs: 3500
}

const ABBREVIATION =
  /(?:^|\s)(?:mr|mrs|ms|dr|prof|st|vs|etc|e\.g|i\.e|eq|fig|no|vol|al|approx|dept|sec|ch|[a-z])\.$/i
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/

export const joinTokens = (t: Tok[]): string => t.map((x) => x.text).join('').replace(/\s+/g, ' ').trim()

/** Pauses between two words are counted up to this duration in the length of a caption. */
const GAP_MAX_MS = 600

/** Duration of the speech from the first to the last token. A speaker who writes on the board makes long pauses within a sentence. */
export const spokenMs = (toks: Tok[]): number =>
  toks.reduce((ms, t, i) => ms + t.t1 - t.t0 + (i ? Math.min(GAP_MAX_MS, Math.max(0, t.t0 - toks[i - 1].t1)) : 0), 0)

export class Segmenter {
  private toks: Tok[] = []

  constructor(private readonly opt: SegmenterOptions = DEFAULT_SEGMENTER) {}

  push(tokens: Tok[]): void {
    // Punctuation that arrives after a cut belongs to the previous caption.
    const from = this.toks.length ? 0 : tokens.findIndex((t) => /[\p{L}\p{N}]/u.test(t.text))
    if (from >= 0) this.toks.push(...tokens.slice(from))
  }

  get pending(): Tok[] {
    return this.toks
  }

  get text(): string {
    return joinTokens(this.toks)
  }

  /**
   * @param quiet duration of silence after the last word
   * @param maxMs length at which the caption ends at any boundary
   */
  next(quiet: number, maxMs = this.opt.maxMs): Cut | null {
    if (this.toks.length === 0) return null
    const start = this.toks[0].t0

    for (let i = 0; i < this.toks.length - 1; i++) {
      if (this.toks[i].t1 - start < this.opt.minSentenceMs) continue
      if (this.isSentenceEnd(i)) return this.cut(i, 'sentence')
    }

    if (quiet >= (SENTENCE_END.test(this.text) ? this.opt.pauseMs * 0.6 : this.opt.pauseMs)) {
      return this.cut(this.toks.length - 1, 'pause')
    }

    if (spokenMs(this.toks) > maxMs) return this.cut(this.bestBreak(start), 'length')
    return null
  }

  /**
   * Known duration of silence after the last word.
   * @param decodedMs position up to which audio has been decoded
   * @param silenceMs length of the silence that ends at decodedMs
   */
  quietMs(decodedMs: number, silenceMs: number): number {
    const last = this.toks[this.toks.length - 1]
    return last ? Math.min(silenceMs, decodedMs - last.t1) : 0
  }

  /** Ends the caption after the last word received, at a pause determined externally. */
  end(): Cut | null {
    return this.toks.length ? this.cut(this.toks.length - 1, 'pause') : null
  }

  /** Cuts after token i, a boundary determined externally. */
  cutAfter(i: number): Cut | null {
    return i >= 0 && i < this.toks.length - 1 ? this.cut(i, 'probe') : null
  }

  flush(): Cut | null {
    return this.toks.length ? this.cut(this.toks.length - 1, 'flush') : null
  }

  /** Whether a word starts at token i, so that a cut before it does not split a word. */
  private startsWord(i: number): boolean {
    const t = this.toks[i]?.text ?? ' '
    return /^\s/.test(t) || CJK.test(t[0] ?? '') || CJK.test(this.toks[i - 1]?.text.slice(-1) ?? '')
  }

  private isSentenceEnd(i: number): boolean {
    if (!SENTENCE_END.test(this.toks[i].text.trimEnd()) || !this.startsWord(i + 1)) return false
    const before = joinTokens(this.toks.slice(Math.max(0, i - 6), i + 1))
    return !ABBREVIATION.test(before)
  }

  private bestBreak(start: number): number {
    let clause = -1
    let gapAt = -1
    let gap = -1
    for (let i = 0; i < this.toks.length - 1; i++) {
      if (this.toks[i].t1 - start < this.opt.minClauseMs || !this.startsWord(i + 1)) continue
      if (CLAUSE_END.test(this.toks[i].text.trimEnd())) clause = i
      const g = this.toks[i + 1].t0 - this.toks[i].t1
      if (g >= gap) {
        gap = g
        gapAt = i
      }
    }
    if (clause >= 0) return clause
    return gapAt >= 0 ? gapAt : this.toks.length - 1
  }

  private cut(i: number, reason: Cut['reason']): Cut {
    const head = this.toks.slice(0, i + 1)
    this.toks = this.toks.slice(i + 1)
    return {
      text: joinTokens(head),
      t0: head[0].t0,
      t1: head[head.length - 1].t1,
      lastT0: (head.findLast((t) => /[\p{L}\p{N}]/u.test(t.text)) ?? head[0]).t0,
      nextT0: this.toks[0]?.t0 ?? null,
      sure: Math.min(1, ...head.filter((t) => /[\p{L}\p{N}]/u.test(t.text)).map((t) => t.p ?? 1)),
      reason
    }
  }
}

/** Position directly after the last sentence end that is followed by more text, or -1. */
export function lastInnerSentenceEnd(text: string): number {
  let found = -1
  for (const m of text.matchAll(/[.?!。？！؟।]["'”’)]*(?=\s|[\u3040-\u30ff\u3400-\u9fff])/gu)) {
    const end = m.index + m[0].length
    if (end < text.trimEnd().length && !ABBREVIATION.test(text.slice(0, end))) found = end
  }
  return found
}

/** Positions directly after the commas and similar marks that are followed by more text, last one first. */
export function innerClauseEnds(text: string): number[] {
  return [...text.trimEnd().matchAll(/[,;:](?=\s)|[，；：](?=.)/gu)].map((m) => m.index + m[0].length).reverse()
}

const WORD = /[\u3040-\u30ff\u3400-\u9fff]|[^\P{L}\u3040-\u30ff\u3400-\u9fff]+|\p{N}+/gu
const wordsOf = (s: string): string[] => (s.match(WORD) ?? []).map((w) => w.toLowerCase())

/** Number of words to insert and delete between every beginning of `a` (rows) and of `b` (columns). */
function differences(a: string[], b: string[]): number[][] {
  const rows = [b.map((_, j) => j)]
  rows[0].push(b.length)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) row.push(a[i - 1] === b[j - 1] ? rows[i - 1][j - 1] : 1 + Math.min(rows[i - 1][j], row[j - 1]))
    rows.push(row)
  }
  return rows
}

/** Minimum agreement of the words around a boundary: three words, or two of them next to it. */
const EVIDENCE = 3
/** Both sides of a boundary agree beyond doubt. */
const CERTAIN = 6
/** Additional differences between the complete texts that are accepted for a boundary with agreeing words. */
const TOLERANCE = 2
/** The stream is at most about this many words behind the other transcript. */
const LATE_WORDS = 6

/**
 * Finds the token after which the stream has to be cut to match a sentence end in another transcript of the same
 * audio. Returns -1 unless the words next to the boundary agree, also while the stream has not reached it yet. Speakers repeat
 * phrases, so these words may occur several times: the position also has to be the best one for the complete texts.
 */
export function locateBoundary(toks: Tok[], head: string, tail: string): number {
  const words: { w: string; tok: number }[] = []
  let joined = ''
  const owner: number[] = []
  toks.forEach((t, i) => {
    joined += t.text
    for (let k = 0; k < t.text.length; k++) owner.push(i)
  })
  for (const m of joined.matchAll(WORD)) words.push({ w: m[0].toLowerCase(), tok: owner[m.index + m[0].length - 1] })
  const h = wordsOf(head)
  const t = wordsOf(tail)
  if (h.length < 3 || !t.length) return -1
  const s = words.map((x) => x.w)
  const before = differences(h, s)[h.length]
  const cost = (k: number): number => {
    const d = differences(t, s.slice(k))
    // Either text may end first.
    return before[k] + Math.min(...d[t.length], ...d.map((row, i) => row[row.length - 1] + Math.max(0, t.length - i - LATE_WORDS)))
  }
  let best = -1
  let least = Infinity
  for (let k = 1; k < words.length; k++) {
    // A single word is evidence only if both transcripts contain it.
    if (t.length === 1 && s[k] !== t[0]) continue
    let score = 0
    for (let n = 1; n <= 3; n++) if (h[h.length - n] !== undefined && s[k - n] === h[h.length - n]) score += n === 1 ? 2 : 1
    for (let n = 0; n < 3; n++) if (t[n] !== undefined && s[k + n] === t[n]) score += n === 0 ? 2 : 1
    // Both transcripts may diverge by a few words, and by more if there is no doubt.
    if (score < EVIDENCE || (score < CERTAIN && Math.abs(k - h.length) > 3 + h.length * 0.2)) continue
    const c = cost(k) - score / 10
    if (c < least) {
      least = c
      best = k
    }
  }
  if (best < 0) return -1
  for (let k = 1; k <= words.length; k++) if (before[k] < least - TOLERANCE && cost(k) < least - TOLERANCE) return -1
  // Keep punctuation tokens that follow the last word on this side of the cut.
  let i = words[best - 1].tok
  while (i + 1 < words[best].tok && !/[\p{L}\p{N}]/u.test(toks[i + 1].text)) i++
  return i < words[best].tok ? i : -1
}

/** Number of words at the beginning of `tail`, the text behind a boundary, that the stream has missed. */
export function missedWords(toks: Tok[], tail: string): number {
  const s = wordsOf(joinTokens(toks))
  const t = wordsOf(tail)
  for (let i = 0; i < Math.min(3, s.length - 1); i++) {
    const j = t.findIndex((w, k) => w === s[i] && t[k + 1] === s[i + 1])
    if (j >= 0) return Math.max(0, j - i)
  }
  return 0
}
