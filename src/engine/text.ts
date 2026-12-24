import type { GlossaryTerm } from '../shared/types'

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/

export const SENTENCE_END = /[.?!。？！؟।]["'”’)]*$/
export const CLAUSE_END = /[,;:，；：、،]$/

/** Comparable units: lower-cased words, or single characters for CJK. */
export function units(s: string): string[] {
  const out: string[] = []
  for (const w of s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (CJK.test(w)) out.push(...w)
    else out.push(w)
  }
  return out
}

/** Edit distance over units, normalised by the longer input. 0 = same, 1 = unrelated. */
export function distance(a: string, b: string): number {
  const x = units(a)
  const y = units(b)
  if (!x.length && !y.length) return 0
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j)
  for (let i = 1; i <= x.length; i++) {
    const cur = [i]
    for (let j = 1; j <= y.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[y.length] / Math.max(x.length, y.length)
}

/** True when a decoder got stuck repeating itself. */
export function isLooping(s: string): boolean {
  const u = units(s)
  for (let n = 1; n <= 8; n++) {
    let run = 1
    for (let i = n; i + n <= u.length; i += n) {
      const same = u.slice(i, i + n).every((w, k) => w === u[i - n + k])
      run = same ? run + 1 : 1
      if (run >= (n === 1 ? 6 : 4)) return true
    }
  }
  return false
}

/**
 * Choose between the streaming text and the refined text. The refiner is more
 * accurate but is a language model, so on odd audio it can invent, repeat or
 * drop content; the streaming text then acts as the witness.
 */
export function chooseTranscript(stream: string, refined: string): string {
  const r = refined.trim()
  if (!r) return stream
  if (isLooping(r) && !isLooping(stream)) return stream
  const ns = units(stream).length
  const nr = units(r).length
  if (ns >= 4 && (nr < ns * 0.5 || nr > ns * 1.8 + 3)) return stream
  if (ns >= 6 && distance(stream, r) > 0.65) return stream
  return repairEdges(stream, r)
}

const FILLER = /(^|[\s,])(?:uh|um|uhm|erm|ah|eh|hmm|mm)(?=[\s,.?!]|$)[,]?/gi

/** Drop hesitation sounds before translation; the transcript keeps them. */
export function stripFillers(s: string): string {
  const out = s.replace(FILLER, '$1').replace(/\s+/g, ' ').replace(/\s+([,.?!])/g, '$1').replace(/^[\s,]+/, '').trim()
  return out
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Glossary entries that occur in the text, longest first, overlaps removed. */
export function matchTerms(text: string, terms: GlossaryTerm[], limit = 12): GlossaryTerm[] {
  const hits: GlossaryTerm[] = []
  let rest = text
  for (const t of [...terms].sort((a, b) => b.src.length - a.src.length)) {
    if (!t.tgt || !t.src) continue
    const re = CJK.test(t.src)
      ? new RegExp(escape(t.src), 'gu')
      : new RegExp(`(?<![\\p{L}\\p{N}])${escape(t.src)}(?:s|es)?(?![\\p{L}\\p{N}])`, /^[A-Z0-9]{2,5}$/.test(t.src) ? 'gu' : 'giu')
    if (!re.test(rest)) continue
    hits.push(t)
    rest = rest.replace(re, ' ')
    if (hits.length >= limit) break
  }
  return hits
}

export function commonPrefix(a: string, b: string): string {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  // Never split a surrogate pair.
  if (i > 0 && /[\ud800-\udbff]/.test(a[i - 1])) i--
  return a.slice(0, i)
}

/** The recogniser emits word pieces, so the last word of live text may be cut short. */
export function dropOpenWord(s: string): string {
  if (/[^\p{L}\p{N}]$/u.test(s) || CJK.test(s.slice(-1))) return s
  return s.replace(/\s*\S+$/u, '')
}

/** Hide the least reliable end of a live translation; it is what changes most. */
export function maskTail(s: string): string {
  if (CJK.test(s)) return s.slice(0, Math.min(Math.floor(s.length / 2), s.length - 3 > 0 ? s.length - 3 : 0))
  const words = s.match(/\s*\S+/gu) ?? []
  return words.slice(0, Math.floor(words.length / 2)).join('')
}

/**
 * Cutting audio between two run-together words can clip a short first or last
 * word ("the", "all"). The streaming text heard it, so put it back.
 */
export function repairEdges(stream: string, refined: string): string {
  const s = units(stream)
  const r = units(refined)
  if (r.length < 3 || s.length < 4 || CJK.test(stream)) return refined
  let out = refined
  const raw = stream.split(/\s+/)
  if (s[1] === r[0] && s[2] === r[1] && s[0] !== r[0] && units(raw[0]).length === 1) {
    const keepCase = /^\S*[A-Z]\S*[A-Z]|^I\b/.test(out) || /^[A-Z]/.test(raw[1] ?? '')
    const rest = keepCase ? out : out[0].toLowerCase() + out.slice(1)
    out = raw[0][0].toUpperCase() + raw[0].slice(1) + ' ' + rest
  }
  const n = s.length
  const m = r.length
  if (s[n - 2] === r[m - 1] && s[n - 3] === r[m - 2] && s[n - 1] !== r[m - 1]) {
    const end = out.match(/[.?!]+$/)?.[0] ?? ''
    out = out.slice(0, out.length - end.length) + ' ' + raw[raw.length - 1].replace(/[^\p{L}\p{N}]+$/u, '') + end
  }
  return out
}

const WIDE: Record<string, string> = { ',': '，', '.': '。', '?': '？', '!': '！', ';': '；', ':': '：' }
/** Some models write Chinese with Latin punctuation. Numbers such as 3.5 stay as they are. */
export const widePunctuation = (s: string): string =>
  s.replace(/([\u3040-\u30ff\u3400-\u9fff])([,.?!;:])(?=\s*(?:[\u3040-\u30ff\u3400-\u9fff]|$))\s*/gu, (_, a: string, b: string) => a + WIDE[b])

const letters = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

/** 1 = same letters, 0 = nothing in common. */
function similarity(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length, 1)
}

/** Pairs of positions that hold the same unit in both lists, in order. */
function anchors(a: string[], b: string[]): [number, number][] {
  const w = b.length + 1
  const len = new Uint16Array((a.length + 1) * w)
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      len[i * w + j] = a[i] === b[j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1])
  const out: [number, number][] = []
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) out.push([i++, j++])
    else if (len[(i + 1) * w + j] >= len[i * w + j + 1]) i++
    else j++
  }
  return out
}

interface Piece {
  key: string
  from: number
  to: number
}
const pieces = (s: string): Piece[] =>
  [...s.matchAll(/[\u3040-\u30ff\u3400-\u9fff]|(?:(?![\u3040-\u30ff\u3400-\u9fff])[\p{L}\p{N}\-])+/gu)].map((m) => ({ key: letters(m[0]), from: m.index, to: m.index + m[0].length }))

/** How alike a term and what the refiner wrote instead must be when the stream heard the term. */
const TERM_LIKENESS = 0.45
/** Without the stream: a long word that fell apart into several ("Kenya Rwanda" for "Kinyarwanda"). */
const BROKEN_LIKENESS = 0.75
const BROKEN_FROM = 8

/** "KinyaBERT" and "NLP" are written like no ordinary word; "Semantic" is only a word with a capital. */
const distinct = (s: string): boolean => /\p{L}.*\p{Lu}/u.test(s)
const startsSentence = (s: string, at: number): boolean => /(?:^|[.?!]["'”’)]*)\s*$/.test(s.slice(0, at))

/**
 * The best refiner does not take a glossary, but the streaming recogniser does.
 * Where the stream heard a glossary term and the refiner wrote something of
 * similar spelling at the same place, the term is right. Both conditions are
 * needed: the stream alone also hears terms that were never said, and spelling
 * alone would turn ordinary words into terms.
 */
export function restoreTerms(stream: string, refined: string, terms: string[]): string {
  const a = pieces(stream)
  let out = refined
  // Longest first, so that "BERT" does not break up "KinyaBERT".
  for (const term of [...terms].sort((x, y) => y.length - x.length)) {
    const want = pieces(term)
    const key = letters(term)
    if (!want.length || key.length < 2) continue
    out = joinTerm(out, term, key, want.length)
    for (let i = 0; i < a.length; i++) {
      // The stream may write a term as one word or as several.
      let end = i
      let got = ''
      while (end < a.length && got.length < key.length) got += a[end++].key
      if (got !== key) continue
      const b = pieces(out)
      const same = anchors(a.map((x) => x.key), b.map((x) => x.key))
      const lo = (same.findLast(([x]) => x < i)?.[1] ?? -1) + 1
      const hi = same.find(([x]) => x >= end)?.[1] ?? b.length
      let best: { from: number; to: number; score: number } | null = null
      for (let p = lo; p < hi; p++) {
        for (let q = p + 1; q <= Math.min(hi, p + want.length + 3); q++) {
          const text = b.slice(p, q).map((x) => x.key).join('')
          // Chinese terms are misheard as other characters of the same sound, so only their number can agree.
          const score = CJK.test(term) ? (text.length === key.length && hi - lo === key.length ? 1 : 0) : similarity(text, key)
          if (score > (best?.score ?? 0)) best = { from: b[p].from, to: b[q - 1].to, score }
        }
      }
      if (best && best.score >= TERM_LIKENESS && (letters(out.slice(best.from, best.to)) !== key || distinct(term))) out = put(out, best, term)
      i = end - 1
    }
  }
  return out
}

const put = (s: string, at: { from: number; to: number }, term: string): string => s.slice(0, at.from) + term + s.slice(at.to)

/** Terms the refiner heard but wrote in another way: "Kinya Bert", "Bert", "BIL-STM CRF". */
function joinTerm(text: string, term: string, key: string, words: number): string {
  if (CJK.test(term)) return text
  let out = text
  for (let p = 0; ; p++) {
    const b = pieces(out)
    if (p >= b.length) return out
    const like = (from: number, to: number): number => similarity(b.slice(from, to).map((x) => x.key).join(''), key)
    for (let q = Math.min(b.length, p + words + 2); q > p; q--) {
      const at = { from: b[p].from, to: b[q - 1].to }
      const now = out.slice(at.from, at.to)
      if (now === term || /[.?!,;:]\s/.test(now)) continue
      const spelled = b.slice(p, q).map((x) => x.key).join('')
      const equal = spelled === key && distinct(term) && (q - p !== words || distinct(now) || (/^\p{Lu}/u.test(now) && !startsSentence(out, at.from)))
      // Every part must belong to the term: "of Kinyarwanda" is not a broken word.
      const broken =
        q - p > words && key.length >= BROKEN_FROM && spelled !== key && like(p, q) >= BROKEN_LIKENESS &&
        b.slice(p, q).every((x) => x.key.length > 2) && like(p, q) > like(p + 1, q) && like(p, q) > like(p, q - 1)
      if (equal || broken) {
        out = put(out, at, term)
        break
      }
    }
  }
}
