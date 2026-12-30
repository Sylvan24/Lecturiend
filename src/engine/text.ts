import { COMMON_WORDS } from '../shared/common-words'
import type { GlossaryTerm } from '../shared/types'

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/

export const SENTENCE_END = /[.?!。？！؟।]["'”’)]*$/
export const CLAUSE_END = /[,;:，；：、،]$/

const UNIT = new RegExp(`${CJK.source}|(?:(?!${CJK.source})[\\p{L}\\p{N}])+`, 'gu')

/** Comparable units: lower-case words, or single characters for CJK text. A Latin word within Chinese text is one unit. */
export const units = (s: string): string[] => s.toLowerCase().match(UNIT) ?? []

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

/** Letters outside of the scripts used by both languages and by mathematics. */
const FOREIGN = /(?![\p{Script=Latin}\p{Script=Han}\p{Script=Greek}])\p{L}/u
/** Letters that neither language uses. They are legitimate only where another text of the same speech contains them as well. */
export const foreignLetters = (s: string): string[] => [...s].filter((c) => FOREIGN.test(c))

/** Share of the streaming text that a longer refined text has to contain in the same order. */
const CONTAINED = 0.7

/** What is known about a refined text apart from its wording. */
export interface Evidence {
  /** Mean probability of its tokens, or null if the model does not provide it. */
  confidence: number | null
  /** Length of the audio. */
  ms: number
}

/**
 * Mean token probability below which a text may be invented. Texts that models produced for noise reached 0.55 at most, correct
 * English sentences within Chinese speech 0.75 at least.
 */
const CONFIDENT = 0.65
/** Words, or Chinese characters, per second that nobody exceeds for a whole sentence. */
const RATE_MAX = 8
/** Fewer words per second mean that the stream has not recognized most of the speech. */
const RATE_SPARSE = 1

/** Whether a text can be used although the stream does not confirm it. */
export function credible(text: string, { confidence, ms }: Evidence): boolean {
  const n = units(text).length
  return n >= 3 && n <= 2 + (ms / 1000) * RATE_MAX && !isLooping(text) && !foreignLetters(text).length && (confidence === null || confidence >= CONFIDENT)
}

/**
 * Selects between streaming text and refined text. The refiner is more accurate but is a language model and may
 * invent, repeat or omit content on unusual audio; the streaming text serves as the reference.
 */
export function chooseTranscript(stream: string, refined: string, evidence?: Evidence): string {
  const r = refined.trim()
  if (!r) return stream
  if (isLooping(r) && !isLooping(stream)) return stream
  const x = units(stream)
  const y = units(r)
  const ns = x.length
  const nr = y.length
  if (evidence && nr > ns && ns < (evidence.ms / 1000) * RATE_SPARSE && credible(r, evidence)) return r
  if (ns >= 4 && nr < ns * 0.5) return stream
  // A letter that neither language uses is an error; the streaming text is preferred if it is complete at this point.
  if (foreignLetters(r).length && !foreignLetters(stream).length && ns >= nr * 0.8) return stream
  // The stream omits words, in particular English words within Chinese speech. Additional words are therefore plausible if the
  // refined text contains what the stream has recognized.
  if (ns >= 6 && nr > ns && nr <= ns * 4 && shared(x, y) >= ns * CONTAINED) return repairEdges(stream, r)
  if (ns >= 4 && nr > ns * 1.8 + 3) return stream
  if (ns >= 6 && distance(stream, r) > 0.65) return stream
  return repairEdges(stream, r)
}

/** Length of the longest common subsequence. */
function shared(x: string[], y: string[]): number {
  let prev = new Array<number>(y.length + 1).fill(0)
  for (const a of x) {
    const cur = [0]
    for (let j = 1; j <= y.length; j++) cur[j] = a === y[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1])
    prev = cur
  }
  return prev[y.length]
}

const FILLER = /(^|[\s,])(?:uh|um|uhm|erm|ah|eh|hmm|mm)(?=[\s,.?!]|$)[,]?/gi

const FILLER_ZH = /(^|[\s，。、？！])[呃嗯唔额]+(?=[，。、？！\s]|$)[，、]?/gu

/** A word that is started again: "they, they, they're". Without a comma, or for emphasis and numbers, the repetition is intended. */
const STUTTER = /(?<![\p{L}\p{N}'’-])(?!(?:no|yes|yeah|very|really|so|much|many|more|far|never|again|okay|ok|bye|hey|please|one|two|three|four|five|six|seven|eight|nine|ten|zero|oh)\b)([\p{Script=Latin}]+(?:['’][\p{Script=Latin}]+)?)(?:,|\s*[-–—]|\.\.\.|…)\s*(?=\1(?![\p{L}\p{N}]))/giu

/** Removes hesitation sounds and restarted words before translation; the transcript keeps them. */
export function stripFillers(s: string): string {
  const out = s.replace(FILLER, '$1').replace(FILLER_ZH, '$1').replace(/\s+/g, ' ').replace(/\s+([,.?!])/g, '$1').replace(/^[\s,]+/, '').trim()
  return out.replace(STUTTER, '')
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

/** The first `n` characters without a divided word at their end. */
export function wholeWords(s: string, n: number): string {
  if (n >= s.length) return s
  const word = /[^\s\u3040-\u30ff\u3400-\u9fff]/u
  let i = Math.max(0, n)
  while (i > 0 && word.test(s[i - 1]) && word.test(s[i])) i--
  return s.slice(0, i).trimEnd()
}

/**
 * Beginning that two translations have in common, without a divided word and without a space at its end. Both would force the
 * model to continue in the middle of a word, or with one of the few pieces that do not begin with a space, mostly digits.
 * @param open the last word of `b` may be incomplete
 */
export function agreedWords(a: string, b: string, open = false): string {
  const n = commonPrefix(a, b).length
  const [x, y] = [wholeWords(a, n), wholeWords(b, n)]
  const s = (x.length < y.length ? x : y).trimEnd()
  return open && s.length === b.length ? dropOpenWord(s).trimEnd() : s
}

/** Whether `later` repeats all words of `earlier` and only adds further ones. */
export function extendsText(earlier: string, later: string): boolean {
  const y = units(later)
  return units(earlier).every((w, i) => w === y[i])
}

/** Maximum distance between a sentence end in the translation and its expected position, as a share of the text. */
const DIVIDE_WITHIN = 0.2

/**
 * Position at which a translation continues with the next sentence, if its source is divided after `share` of its length. Null if the
 * translation has no sentence end near this position.
 */
export function sentenceBorder(s: string, share: number): number | null {
  const ends = [...s.matchAll(/[。！？!?]["”’）)]*\s*|\.["”’)]*\s+/gu)].map((m) => m.index + m[0].length).filter((n) => n < s.length)
  const best = ends.reduce<number | null>((a, n) => (a === null || Math.abs(n - share * s.length) < Math.abs(a - share * s.length) ? n : a), null)
  return best !== null && Math.abs(best - share * s.length) <= DIVIDE_WITHIN * s.length ? best : null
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
  // The border was within the last word: "outcome" became "out".
  if (s[n - 2] === r[m - 2] && s[n - 1] !== r[m - 1] && s[n - 1].startsWith(r[m - 1]) && s[n - 1].length >= r[m - 1].length + 3) {
    const end = out.match(/[^\p{L}\p{N}]*$/u)?.[0] ?? ''
    out = out.slice(0, out.length - end.length) + s[n - 1].slice(r[m - 1].length) + end
  }
  if (s[n - 2] === r[m - 1] && s[n - 3] === r[m - 2] && s[n - 1] !== r[m - 1]) {
    const end = out.match(/[.?!]+$/)?.[0] ?? ''
    out = out.slice(0, out.length - end.length) + ' ' + raw[raw.length - 1].replace(/[^\p{L}\p{N}]+$/u, '') + end
  }
  return out
}

/**
 * The audio of a caption may begin with the last word of the previous one, which the second pass then writes again: "a trivial
 * property." and "Property, but". Words that end the previous caption are removed if the streaming text begins after them.
 */
export function withoutRepeated(before: string, stream: string, refined: string): string {
  const b = units(before)
  const s = units(stream)
  const r = units(refined)
  for (const k of [2, 1]) {
    if (b.length < k || r.length <= k || r[0] === s[0] || r[k] !== s[0] || r.slice(0, k).some((w, i) => w !== b[b.length - k + i])) continue
    const out = refined.slice([...refined.matchAll(UNIT)][k].index)
    return /^\P{Lu}*\p{Lu}/u.test(refined) ? out.charAt(0).toUpperCase() + out.slice(1) : out
  }
  return refined
}

/** Number of words that have to be equal where two texts are joined, and the distance from the beginning in which they are searched. */
const JOINT = 3
const JOINT_WITHIN = 8

/**
 * Beginning of a caption that was divided from the previous one. `earlier` was heard together with the previous caption, `refined`
 * only from the border on, where the first words may be damaged. If the earlier beginning agrees better with the stream, it is retained up to
 * the first words that both have in common.
 */
export function withBeginning(earlier: string, stream: string, refined: string): string {
  const [e, s, r] = [units(earlier), units(stream), units(refined)]
  if (r[0] === e[0] && r[1] === e[1]) return refined
  const [a, b] = [[...earlier.matchAll(UNIT)], [...refined.matchAll(UNIT)]]
  for (let i = 1; i < Math.min(JOINT_WITHIN, e.length - JOINT + 1); i++) {
    for (let j = 0; j < Math.min(i + 1, r.length - JOINT + 1); j++) {
      const joint = r.slice(j, j + JOINT)
      if (!joint.every((w, k) => w === e[i + k])) continue
      const at = s.findIndex((_, k) => joint.every((w, n) => w === s[k + n]))
      const head = at > 0 ? s.slice(0, at).join(' ') : null
      return head !== null && distance(head, e.slice(0, i).join(' ')) < distance(head, r.slice(0, j).join(' ')) ? earlier.slice(0, a[i].index) + refined.slice(b[j].index) : refined
    }
  }
  return refined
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

/** Share of the known text that has to be found in the stream before the rest of the stream is appended to it. */
const KNOWN_SHARE = 0.5

/**
 * Open text of the second pass, continued by the words that the stream has recognized since. Both transcripts are joined at the
 * last word they have in common, because the last words of the second pass may be cut off by the end of its audio.
 */
export function continueText(known: string, stream: string): string {
  const [a, b] = [pieces(known), pieces(stream)]
  const [i, j] = anchors(a.map((x) => x.key), b.map((x) => x.key)).at(-1) ?? [-1, -1]
  if (i < 0 || i + 1 < a.length * KNOWN_SHARE) return b.length > a.length ? stream : known
  // The stream emits words later than they are spoken and has not reached the end of the known text yet.
  if (b.length - j <= a.length - i) return known
  return known.slice(0, a[i].to) + stream.slice(b[j].to)
}

/** Minimum similarity between a term and the refined text if the stream contains the term. */
const TERM_LIKENESS = 0.45
/** Minimum similarity without support from the stream, for a long word that was split ("Kenya Rwanda" for "Kinyarwanda"). */
const BROKEN_LIKENESS = 0.75
const BROKEN_FROM = 8

/** Distinguishes terms with unusual capitalization ("KinyaBERT", "NLP") from ordinary capitalized words ("Semantic"). */
const distinct = (s: string): boolean => /\p{L}.*\p{Lu}/u.test(s)
const startsSentence = (s: string, at: number): boolean => /(?:^|[.?!]["'”’)]*)\s*$/.test(s.slice(0, at))

/**
 * Whether an English term can be recognized reliably within Chinese speech. Common words need no help, and words of one syllable
 * are too short to be verified: they replaced other short words.
 */
export function distinctive(term: string): boolean {
  if (!/^[A-Za-z][A-Za-z\d' +./-]*$/.test(term)) return false
  return /[ -]/.test(term) || ((term.match(/[aeiouy]+(?!$)|[aiouy]$/gi)?.length ?? 0) > 1 && !COMMON_WORDS.has(term.toLowerCase()))
}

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
