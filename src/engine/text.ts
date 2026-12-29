import type { GlossaryTerm } from '../shared/types'

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/

export const SENTENCE_END = /[.?!。？！؟।]["'”’)]*$/
export const CLAUSE_END = /[,;:，；：、،]$/

/** Comparable units: lower-case words, or single characters for CJK text. */
export function units(s: string): string[] {
  const out: string[] = []
  for (const w of s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (CJK.test(w)) out.push(...w)
    else out.push(w)
  }
  return out
}

/** Edit distance over units, normalized by the longer input. 0 = identical, 1 = unrelated. */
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

/** Words at the end of `whole` that follow the part corresponding to `start`, an incomplete transcript of the same audio. */
export function missingTail(start: string, whole: string): string[] {
  const x = units(start)
  const y = units(whole)
  let row = Array.from({ length: y.length + 1 }, (_, j) => j)
  for (let i = 1; i <= x.length; i++) {
    const cur = [i]
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(row[j] + 1, cur[j - 1] + 1, row[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1))
    row = cur
  }
  return y.slice(row.lastIndexOf(Math.min(...row)))
}

/** Detects decoder output that consists of repetitions. */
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
 * Selects between streaming text and refined text. The refiner is more accurate but is a language model and may
 * invent, repeat or omit content on unusual audio; the streaming text serves as the reference.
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

const FILLER_ZH = /(^|[\s，。、？！])[呃嗯唔额]+(?=[，。、？！\s]|$)[，、]?/gu

/** Removes hesitation sounds before translation; the transcript keeps them. */
export function stripFillers(s: string): string {
  const out = s.replace(FILLER, '$1').replace(FILLER_ZH, '$1').replace(/\s+/g, ' ').replace(/\s+([,.?!])/g, '$1').replace(/^[\s,]+/, '').trim()
  return out
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const WORD = /[\p{L}\p{N}]+/gu

interface Entry {
  term: GlossaryTerm
  /** Position in the list, which decides between terms of equal length. */
  at: number
}

/** Terms by their first word, or by their first character if the text has no word separators. */
interface TermIndex {
  words: Map<string, Entry[]>
  chars: Map<string, Entry[]>
  rest: Entry[]
}

const indexes = new WeakMap<GlossaryTerm[], TermIndex>()

function indexOf(terms: GlossaryTerm[]): TermIndex {
  const known = indexes.get(terms)
  if (known) return known
  const x: TermIndex = { words: new Map(), chars: new Map(), rest: [] }
  const add = (m: Map<string, Entry[]>, key: string, e: Entry): void => void (m.get(key)?.push(e) ?? m.set(key, [e]))
  terms.forEach((term, at) => {
    if (!term.tgt || !term.src) return
    const first = term.src.match(/^[\p{L}\p{N}]+/u)?.[0]
    if (CJK.test(term.src)) add(x.chars, term.src[0], { term, at })
    else if (first) add(x.words, first.toLowerCase(), { term, at })
    else x.rest.push({ term, at })
  })
  indexes.set(terms, x)
  return x
}

/** Terms that may occur in the text, longest first. Downloaded lists contain thousands of entries. */
function candidates(text: string, terms: GlossaryTerm[]): GlossaryTerm[] {
  const x = indexOf(terms)
  const lower = text.toLowerCase()
  const words = new Set<string>()
  for (const [w] of lower.matchAll(WORD)) {
    words.add(w)
    if (w.endsWith('s')) words.add(w.slice(0, -1))
    if (w.endsWith('es')) words.add(w.slice(0, -2))
  }
  const found = [...x.rest]
  for (const w of words) found.push(...(x.words.get(w) ?? []))
  if (x.chars.size) for (const c of new Set(text)) found.push(...(x.chars.get(c) ?? []))
  return found
    // Compiling an expression takes up to one millisecond, which is avoided for terms that do not occur.
    .filter((e) => lower.includes(e.term.src.toLowerCase()))
    .sort((a, b) => b.term.src.length - a.term.src.length || a.at - b.at)
    .map((e) => e.term)
}

/**
 * Glossary entries that occur in the text, longest first, without overlaps. The index is kept as long as the list, which
 * must not be modified after its first use.
 */
export function matchTerms(text: string, terms: GlossaryTerm[], limit = 12): GlossaryTerm[] {
  const hits: GlossaryTerm[] = []
  let rest = text
  for (const t of candidates(text, terms)) {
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

/** The recognizer emits word pieces, so the last word of live text may be incomplete. */
export function dropOpenWord(s: string): string {
  if (/[^\p{L}\p{N}]$/u.test(s) || CJK.test(s.slice(-1))) return s
  return s.replace(/\s*\S+$/u, '')
}

/** Hides the least reliable end of a live translation, which changes most often. */
export function maskTail(s: string): string {
  if (CJK.test(s)) return s.slice(0, Math.min(Math.floor(s.length / 2), s.length - 3 > 0 ? s.length - 3 : 0))
  const words = s.match(/\s*\S+/gu) ?? []
  return words.slice(0, Math.floor(words.length / 2)).join('')
}

/**
 * Cutting audio between two connected words may remove a short first or last word ("the", "all"). If the streaming
 * text contains it, it is restored.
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
/** Some models write Chinese with Latin punctuation. Numbers such as 3.5 are left unchanged. */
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

/** Pairs of positions with equal units in both lists, in order. */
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

/** Minimum similarity between a term and the refined text if the stream contains the term. */
const TERM_LIKENESS = 0.45
/** Minimum similarity without support from the stream, for a long word that was split ("Kenya Rwanda" for "Kinyarwanda"). */
const BROKEN_LIKENESS = 0.75
const BROKEN_FROM = 8

/** Distinguishes terms with unusual capitalization ("KinyaBERT", "NLP") from ordinary capitalized words ("Semantic"). */
const distinct = (s: string): boolean => /\p{L}.*\p{Lu}/u.test(s)
const startsSentence = (s: string, at: number): boolean => /(?:^|[.?!]["'”’)]*)\s*$/.test(s.slice(0, at))

/**
 * Restores glossary terms in the output of a refiner without glossary support, based on the streaming recognizer,
 * which has it. A term is restored only if the stream contains it and the refiner wrote something with similar
 * spelling at the same position. Both conditions are required: the stream alone also contains terms that were not
 * spoken, and spelling alone would turn ordinary words into terms.
 */
export function restoreTerms(stream: string, refined: string, terms: string[]): string {
  const a = pieces(stream)
  let out = refined
  // Longest first, so that "BERT" does not split "KinyaBERT".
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
          // Chinese terms are misrecognized as other characters with the same pronunciation, so only the number of
          // characters can be compared.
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

/** Terms that the refiner recognized but wrote differently: "Kinya Bert", "Bert", "BIL-STM CRF". */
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
      // Every part must belong to the term: "of Kinyarwanda" is not a split word.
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
